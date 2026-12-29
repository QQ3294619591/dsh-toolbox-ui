//! Local, byte-reversible factoring. Every variable fragment stays on its own
//! line in input order. No timestamp rounding, log sampling or global dictionary.
use crate::primitives::text::finish_replace;
use crate::protocol::{TransformRequest, TransformResponse};
use serde_json::json;

const HEADER: &str = "[lines: @repeat N repeats next row. @prefix/@suffix/@wrap N attaches a JSON string or [left,right] to each of N rows]";
const MIN_SHARED: usize = 10;

fn reserved(line: &str) -> bool {
    ["[lines:", "@repeat", "@prefix", "@suffix", "@wrap"]
        .iter()
        .any(|s| line.starts_with(s))
}

// Prefer whole words and path components. A common partial multibyte code
// point must never become a string boundary.
fn common<'a>(first: &'a str, second: &str, suffix: bool) -> &'a str {
    let boundary = |ch: char| ch.is_whitespace() || "/\\:|=-_.[](){}#,".contains(ch);
    if suffix {
        let mut start = first.len();
        for ((i, a), b) in first.char_indices().rev().zip(second.chars().rev()) {
            if a != b {
                break;
            }
            if boundary(a) {
                start = i;
            }
        }
        &first[start..]
    } else {
        let mut end = 0;
        for ((i, a), b) in first.char_indices().zip(second.chars()) {
            if a != b {
                break;
            }
            if boundary(a) {
                end = i + a.len_utf8();
            }
        }
        &first[..end]
    }
}

// With ISO-dated logs factor out only the date. Keep the complete clock,
// offset and sub-second precision readable on the row where they occurred.
fn date_prefix(prefix: &str) -> Option<&str> {
    let date = prefix.get(..11)?;
    date.bytes()
        .enumerate()
        .all(|(i, b)| match i {
            4 | 7 => b == b'-',
            10 => b == b'T' || b == b' ',
            _ => b.is_ascii_digit(),
        })
        .then_some(date)
}

fn visible_time(prefix: &str) -> &str {
    date_prefix(prefix).unwrap_or(prefix)
}

// Start with the stronger shared edge. Only compare the opposite ends of
// the remaining fragments, so a common prefix and suffix can never overlap.
fn span_label(
    rows: &[&str],
    shared: &str,
    after: bool,
    open_end: bool,
) -> Option<(String, usize, usize)> {
    let n = rows.len();
    let tag = if after { "@suffix" } else { "@prefix" };
    let label = format!("{tag} {n} {}", serde_json::to_string(shared).ok()?);
    let (left, right) = if after {
        (0, shared.len())
    } else {
        (shared.len(), 0)
    };
    let mut pieces = rows.iter().map(|s| &s[left..s.len() - right]);
    let mut extra = pieces.next()?;
    for piece in pieces {
        extra = common(extra, piece, !after);
        if extra.len() < MIN_SHARED {
            return Some((label, left, right));
        }
    }
    if after {
        extra = visible_time(extra);
    }
    if open_end && rows.last()?.len() == shared.len() + extra.len() {
        return Some((label, left, right));
    }
    let edges = if after {
        [extra, shared]
    } else {
        [shared, extra]
    };
    // A second cut must surround an isolated field.
    let dated = date_prefix(edges[0]) == Some(edges[0]);
    if (!dated && !edges[0].ends_with([' ', '\t', '='])) || !edges[1].starts_with([' ', '\t', '|'])
    {
        return Some((label, left, right));
    }
    let both = format!("@wrap {n} {}", serde_json::to_string(&edges).ok()?);
    if both.len() < label.len() + n * extra.len() {
        return Some((both, edges[0].len(), edges[1].len()));
    }
    Some((label, left, right))
}

fn line_end(input: &str) -> &'static str {
    if input.contains("\r\n") { "\r\n" } else { "\n" }
}

fn clean(input: &str) -> bool {
    !input
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
        && !input
            .split_terminator(line_end(input))
            .any(|s| reserved(s) || s.contains(['\r', '\n']))
}

fn pack(input: &str) -> Option<(String, usize)> {
    if input.len() < 100 || !clean(input) {
        return None;
    }
    pack_clean(input)
}

fn pack_clean(input: &str) -> Option<(String, usize)> {
    if input.len() < 100 {
        return None;
    }
    let eol = line_end(input);
    let tail = input.ends_with(eol);
    let lines: Vec<_> = input.split_terminator(eol).collect();
    let mut out = String::with_capacity(input.len());
    out.push_str(HEADER);
    let mut i = 0;
    let mut groups = 0;
    while i < lines.len() {
        let first = lines[i];
        let rest = &lines[i..];
        let repeats = rest.iter().take_while(|s| **s == first).count();
        if repeats >= 3 && (repeats - 1) * (first.len() + eol.len()) > 20 {
            out.push_str(&format!("{eol}@repeat {repeats}{eol}{first}"));
            groups += 1;
            i += repeats;
            continue;
        }
        if rest.len() >= 3 {
            // Seed with three rows, not just two (e.g. 10, 11, 20). No scan
            // over all possible group sizes, even on large repetitive logs.
            let prefix = visible_time(common(common(first, rest[1], false), rest[2], false));
            let suffix = common(common(first, rest[1], true), rest[2], true);
            let after = suffix.len() > prefix.len();
            let shared = if after { suffix } else { prefix };
            if shared.len() >= MIN_SHARED {
                let remove = |s: &&str| {
                    if after {
                        s.ends_with(shared)
                    } else {
                        s.starts_with(shared)
                    }
                };
                let mut n = rest.iter().copied().take_while(remove).count();
                // A final empty residual would look like a trailing EOL. Leave
                // just that row literal instead of rescanning the whole group
                // from each following position in a long unterminated log.
                if !tail && n == rest.len() && rest[n - 1].len() == shared.len() {
                    n -= 1;
                }
                if n < 3 {
                    out.push_str(eol);
                    out.push_str(first);
                    i += 1;
                    continue;
                }
                let (label, left, right) =
                    span_label(&rest[..n], shared, after, !tail && n == rest.len())?;
                // Both offsets are UTF-8 boundaries, proven for every row.
                if n * (left + right) > label.len() + eol.len() {
                    out.push_str(eol);
                    out.push_str(&label);
                    for line in &rest[..n] {
                        out.push_str(eol);
                        out.push_str(&line[left..line.len() - right]);
                    }
                    i += n;
                    groups += 1;
                    continue;
                }
            }
        }
        out.push_str(eol);
        out.push_str(first);
        i += 1;
    }
    if tail {
        out.push_str(eol);
    }
    let saved = input.len().saturating_sub(out.len());
    (groups > 0 && saved >= 80 && saved * 100 >= input.len() * 15).then_some((out, groups))
}

// Database results never go into a sidecar. Compress spaces, not cells:
// internal spaces, blank or NULL fields, non-ASCII widths and literal "|"
// are all recovered without guessing which characters belong to a column.
fn pack_table(input: &str) -> Option<(String, usize)> {
    if !input
        .lines()
        .any(|s| s.contains("-+-") && s.bytes().all(|b| matches!(b, b'-' | b'+')))
        || !input
            .lines()
            .any(|s| s.ends_with(" rows)") || s.ends_with(" row)"))
        || input.contains('~')
        || input.starts_with("[table:")
        || input
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
        || input
            .split_terminator(if input.contains("\r\n") { "\r\n" } else { "\n" })
            .any(|line| line.contains(['\r', '\n']))
    {
        return None;
    }
    let mut out = String::from("[table: ~N~ means N spaces]\n");
    let mut groups = 0;
    let mut rest = input;
    while let Some(start) = rest.find("     ") {
        out.push_str(&rest[..start]);
        let next = rest[start..].trim_start_matches(' ');
        let width = rest.len() - next.len() - start;
        out.push_str(&format!("~{width}~"));
        rest = next;
        groups += 1;
    }
    out.push_str(rest);
    let saved = input.len().saturating_sub(out.len());
    (saved >= 80 && saved * 100 >= input.len() * 15).then_some((out, groups))
}

pub fn apply(request: &TransformRequest, variant: Option<&str>) -> TransformResponse {
    // Logs and format checks often write all diagnostics to stderr. Treat
    // the streams independently, without changing their order or exit code.
    if matches!(variant, Some("logs" | "diagnostics")) {
        let diagnostic_failure = variant == Some("diagnostics") && request.exit_code == Some(1);
        if (request.exit_code != Some(0) && !diagnostic_failure)
            || !clean(&request.stdout)
            || !clean(&request.stderr)
        {
            return TransformResponse::keep(&request.filter, "non-clean-output");
        }
        let stdout = pack_clean(&request.stdout);
        let stderr = pack_clean(&request.stderr);
        if stdout.is_none() && stderr.is_none() {
            return TransformResponse::keep(&request.filter, "no-line-runs");
        }
        let (out, a) = stdout.unwrap_or_else(|| (request.stdout.clone(), 0));
        let (err, b) = stderr.unwrap_or_else(|| (request.stderr.clone(), 0));
        return finish_replace(
            request,
            out,
            err,
            json!({"lossless":true, "format":"line-runs-v1", "groups":a+b}),
            vec![],
        );
    }
    let expected = if variant == Some("directory-diff") {
        1
    } else {
        0
    };
    if request.exit_code != Some(expected) || !request.stderr.is_empty() {
        return TransformResponse::keep(&request.filter, "non-clean-output");
    }
    let table = variant == Some("psql");
    let packed = if table {
        pack_table(&request.stdout)
    } else {
        pack(&request.stdout)
    };
    let Some((out, groups)) = packed else {
        return TransformResponse::keep(&request.filter, "no-line-runs");
    };
    finish_replace(
        request,
        out,
        String::new(),
        json!({"lossless":true, "format":if table { "table-padding" } else { "line-runs-v1" }, "groups":groups}),
        vec![],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn factors_different_times_without_discarding_a_single_one() {
        let input = (0..55)
            .map(|i| format!("2026-10-24T12:01:{i:02}Z 正在等待 worker to become ready\n"))
            .collect::<String>();
        let (out, _) = pack(&input).unwrap();
        assert!(out.contains("@wrap 55"));
        assert_eq!(out.matches("2026-10-24T").count(), 1);
        assert!(out.contains("12:01:54"));
    }

    #[test]
    fn leaves_an_unterminated_empty_residual_literal_in_one_pass() {
        let shared = "api | a very long request prefix | ";
        let mut input = (0..5000)
            .map(|i| format!("{shared}{i}\n"))
            .collect::<String>();
        input.push_str(shared);
        let (out, groups) = pack(&input).unwrap();
        assert_eq!(groups, 1);
        assert!(out.contains("@prefix 5000 "));
        assert!(out.ends_with(&format!("\n4999\n{shared}")));
    }

    #[test]
    fn skips_non_text_collisions_and_mixed_newlines() {
        let repeated = "background tokens still being processed\n".repeat(20);
        for s in [
            "@repeat 2",
            "@suffix 3",
            "@prefix 7",
            "[lines: x]",
            "a\r\n",
            "\0",
            "\x1b[0m",
            "\r",
        ] {
            assert!(pack(&format!("{repeated}{s}")).is_none(), "{s}");
        }
    }

    #[test]
    fn unicode_boundaries_and_nonprofitable_inputs() {
        assert_eq!(common("跨组件 路径", "跨组件 路由", false), "跨组件 ");
        assert_eq!(common("日/🍎.ts", "晨/🍎.ts", true), "/🍎.ts");
        assert!(pack("a\nb\nc").is_none());
        assert!(pack(&"abcdefghij".repeat(2000)).is_none());
    }
}
