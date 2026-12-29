//! Suppress only recognizable passing progress. Keep all diagnostics, failed
//! rows, totals and stderr, including output for runners with nonzero exits.
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};
use serde_json::json;

fn summary(line: &str, runner: &str) -> bool {
    let starts_numeric = line.as_bytes().first().is_some_and(u8::is_ascii_digit);
    match runner {
        "rspec" => starts_numeric && line.contains(" example") && line.contains(" failure"),
        "rake" => {
            starts_numeric
                && line.contains(" runs,")
                && line.contains(" assertions,")
                && line.contains(" failures,")
                && line.contains(" errors")
        }
        "rubocop" => starts_numeric && line.contains(" inspected") && line.contains(" offense"),

        "phpunit" | "pest" | "paratest" => {
            line.starts_with("OK (") && line.contains(" test")
                || line.starts_with("Tests:")
                    && (line.contains("Assertions:") || line.contains("passed"))
        }
        _ => false,
    }
}

// CTest pads the ordinal and test number independently. A status word in
// a failure message is insufficient evidence; require the full result shape.
fn ctest_pass(line: &str) -> Option<(usize, usize, &str, &str)> {
    let (number, result) = line.split_once(" Test ")?;
    let (index, total) = number.split_once('/')?;
    let index = index.parse::<usize>().ok()?;
    let total = total.parse::<usize>().ok()?;
    if index == 0 || index > total {
        return None;
    }
    let (id, row) = result.trim_start().strip_prefix('#')?.split_once(": ")?;
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let (name, duration) = row.rsplit_once(" Passed ")?;
    let secs = duration.trim().strip_suffix(" sec")?.parse::<f64>().ok()?;
    let (name, pad) = name.trim_end().rsplit_once(' ')?;
    if name.is_empty() || !pad.bytes().all(|b| b == b'.') || !secs.is_finite() || secs < 0.0 {
        return None;
    }
    Some((index, total, id, name.trim_end()))
}

fn ctest(raw: &str) -> Option<(String, usize)> {
    let mut out = String::new();
    let mut changed = 0;
    let mut passes = std::collections::BTreeSet::new();
    let mut expected = None;
    let mut confirmed = false;
    let mut start = None;
    for row in raw.split_inclusive('\n') {
        let t = row.trim();
        let prev: Option<(&str, usize)> = start.take();
        if let Some((pct, rest)) = t.split_once("% tests passed, ") {
            if confirmed || pct.parse::<usize>().ok()? > 100 {
                return None;
            }
            let (failed, total) = rest.split_once(" tests failed out of ")?;
            let total = total.parse::<usize>().ok()?;
            if expected != Some(total) || total.checked_sub(failed.parse().ok()?)? != passes.len() {
                return None;
            }
            confirmed = true;
        }
        if !confirmed {
            if let Some((index, total, id, name)) = ctest_pass(t) {
                if *expected.get_or_insert(total) != total || !passes.insert(index) {
                    return None;
                }
                // Never eat another test's Start, or intervening output in -j mode.
                if let Some((label, pos)) = prev
                    && label.split_once(": ") == Some((id, name))
                {
                    out.truncate(pos);
                    changed += 1;
                }
                changed += 1;
                continue;
            }
            if let Some(label) = t.strip_prefix("Start ") {
                start = Some((label.trim_start(), out.len()));
            }
        }
        out.push_str(row);
    }
    confirmed.then_some((out, changed))
}

// A progress row may mix dots and failure/skip markers. Keep the markers in
// order. Stop at the first diagnostic section, even if a later line is dots.
fn compact_progress(t: &str, runner: &str) -> Option<String> {
    let php = matches!(runner, "phpunit" | "pest" | "paratest");
    let (marks, suffix) = match t.split_once(' ') {
        Some((marks, rest))
            if php
                && rest.ends_with("%)")
                && rest
                    .bytes()
                    .all(|b| b.is_ascii_digit() || b" /()%".contains(&b)) =>
        {
            (marks, &t[marks.len()..])
        }
        Some(_) => return None,
        None => (t, ""),
    };
    if marks.len() < 8 {
        return None;
    }
    if marks.bytes().all(|b| b == b'.') {
        return Some(String::new());
    }
    let markers: &[u8] = match runner {
        "rspec" => b".F*",
        "rake" => b".FES",
        "rubocop" => b".CWREF",
        _ if php => b".FESIRWDN",
        _ => return None,
    };
    if !marks.bytes().all(|b| markers.contains(&b)) {
        return None;
    }
    let mut out = String::new();
    let mut dots = 0;
    for c in marks.chars().chain(std::iter::once('\0')) {
        if c == '.' {
            dots += 1;
            continue;
        }
        if dots >= 16 {
            out.push_str(&format!("[{dots} passed]"));
        } else {
            out.push_str(&".".repeat(dots));
        }
        dots = 0;
        if c != '\0' {
            out.push(c);
        }
    }
    out.push_str(suffix);
    (out.len() < t.len()).then_some(out)
}

fn test_runs(raw: &str, runner: &str) -> Option<(String, usize)> {
    if runner == "ctest" {
        return ctest(raw);
    }
    let mut out = String::new();
    let mut changed = 0;
    let mut complete = false;
    let mut details = false;
    for line in raw.split_inclusive('\n') {
        let t = line.trim();
        complete |= summary(t, runner);
        details |= [
            "Failures:",
            "Pending:",
            "Offenses:",
            "Failure:",
            "Error:",
            "There was ",
            "There were ",
            "Finished in ",
            "Time: ",
        ]
        .iter()
        .any(|p| t.starts_with(p))
            || t.ends_with(" Failure:")
            || t.ends_with(" Error:");
        if !complete
            && !details
            && let Some(short) = compact_progress(t, runner)
        {
            if !short.is_empty() {
                let pos = line.find(t)?;
                out.push_str(&line[..pos]);
                out.push_str(&short);
                out.push_str(&line[pos + t.len()..]);
            }
            changed += 1;
        } else {
            out.push_str(line);
        }
    }
    complete.then_some((out, changed))
}

pub fn apply(request: &TransformRequest, variant: Option<&str>) -> TransformResponse {
    let raw = &request.stdout;
    let runner = variant.unwrap_or("rspec");
    let keep = || TransformResponse::keep(&request.filter, "unconfirmed-test-progress");
    if request.exit_code.is_none() || raw.contains(['\x1b', '\0']) {
        return keep();
    }
    let Some((out, changed)) = test_runs(raw, runner) else {
        return keep();
    };
    if changed == 0 {
        return keep();
    }
    let stdout = format!("[{runner}: {changed} progress lines condensed]\n{out}");
    finish_replace(
        request,
        stdout,
        request.stderr.clone(),
        json!({"runner":runner, "condensedProgressLines":changed}),
        vec![LossItem {
            kind: "test-progress".into(),
            count: changed,
            selector_hint: "tail:80".into(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn failure_marker_and_failure_message_are_never_progress() {
        let mut request = TransformRequest {
            protocol: 1,
            filter: "test-progress-v1".into(),
            tool: "bash".into(),
            exit_code: Some(1),
            stdout: format!("{}\n...F....\nFailures:\n  1) keeps #67\n", ".".repeat(500)),
            stderr: "WARNING: unexpected".into(),
        };
        assert!(apply(&request, Some("rspec")).streams.is_none());
        request.stdout.push_str("508 examples, 1 failure\n");
        let streams = apply(&request, Some("rspec")).streams.unwrap();
        assert!(
            streams
                .stdout
                .contains("...F....\nFailures:\n  1) keeps #67\n508 examples, 1 failure")
        );
        assert_eq!(streams.stderr, request.stderr);
        assert!(ctest_pass("1/2 Test #1: demo ...***Failed 0.01 sec").is_none());
        assert!(ctest_pass("1/2 Test #1: demo ... Passed  0.01 sec").is_some());
        assert!(ctest_pass(" 2/2 Test #2: demo ... Passed NaN sec").is_none());
        assert_eq!(
            compact_progress("................F..", "rspec").unwrap(),
            "[16 passed]F.."
        );
    }
}
