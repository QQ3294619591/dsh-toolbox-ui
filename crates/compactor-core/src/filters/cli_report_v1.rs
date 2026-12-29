//! Format-specific presentation changes with original-output recall.
//! Rows are never truncated. Unknown rows survive, including diagnostics.
use crate::primitives::text::finish_replace;
use crate::protocol::{LossItem, TransformRequest, TransformResponse};
use serde_json::json;
use std::fmt::Write;

// Only touch actual Angular chunk rows, never arbitrary space-padded diagnostics.
fn chunk_fields(line: &str) -> Option<(&str, Vec<&str>)> {
    let separator = if line.contains('│') { "│" } else { "|" };
    let cells: Vec<_> = line.split(separator).map(str::trim).collect();
    (3..=4).contains(&cells.len()).then_some((separator, cells))
}

fn chunk_header(line: &str) -> bool {
    chunk_fields(line).is_some_and(|(_, cells)| {
        (cells[0].eq_ignore_ascii_case("initial chunk files")
            || cells[0].eq_ignore_ascii_case("lazy chunk files"))
            && cells[1].eq_ignore_ascii_case("names")
            && cells[2].eq_ignore_ascii_case("raw size")
    })
}

fn chunk_line(line: &str) -> Option<String> {
    let (separator, cells) = chunk_fields(line)?;
    let (n, unit) = cells[2].split_once(' ')?;
    let n = n.parse::<f64>().ok()?;
    if !n.is_finite()
        || n < 0.0
        || !matches!(unit.trim(), "bytes" | "B" | "kB" | "KB" | "MB" | "GB")
    {
        return None;
    }
    if cells[0].is_empty() || cells[0].contains([':', ' ']) {
        return None;
    }
    Some(cells.join(separator))
}

fn count_line(line: &str, columns: usize) -> Option<(String, &str)> {
    let mut rest = line;
    let mut counts = Vec::with_capacity(columns);
    // The command decides the number of columns. Even a leading space or
    // an all-digit component after the final separator belongs to the path.
    for _ in 0..columns {
        let (part, next) = rest.trim_start_matches(' ').split_once(' ')?;
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        counts.push(part);
        rest = next;
    }
    if rest.is_empty() {
        return None;
    }
    Some((counts.join(" "), rest))
}

// GNU wc puts the path after exactly one space. Do not re-split that
// remainder on whitespace or interpret numeric filenames as extra counts.
fn counts(raw: &str, columns: usize) -> Option<(String, usize)> {
    let mut entries = Vec::new();
    for line in raw.lines() {
        let (values, path) = count_line(line, columns)?;
        if path.chars().any(char::is_control) {
            return None;
        }
        let cut = path.rfind('/').map_or(0, |i| i + 1);
        let (dir, file) = path.split_at(cut);
        entries.push((values, dir, file, line.len()));
    }
    let mut out = String::new();
    let mut changed = 0;
    let mut rest = entries.as_slice();
    while let Some((_, dir, _, _)) = rest.first() {
        let n = rest.iter().take_while(|row| row.1 == *dir).count();
        let (group, next) = rest.split_at(n);
        let use_dir = n >= 3
            && !dir.is_empty()
            && dir.trim() == *dir
            && !dir.contains(']')
            && group.iter().all(|row| !row.2.is_empty())
            && (n - 1) * dir.len() > 28;
        if use_dir {
            writeln!(&mut out, "[next {n} files in {dir}]").ok()?;
        }
        for (values, prefix, name, width) in group {
            let root = if use_dir { "" } else { *prefix };
            writeln!(&mut out, "{values} {root}{name}").ok()?;
            if values.len() + 1 + root.len() + name.len() != *width {
                changed += 1;
            }
        }
        rest = next;
    }
    (changed >= 2).then_some((out, changed))
}

fn stash(raw: &str) -> Option<(String, usize)> {
    let mut out = String::new();
    let mut prev = "";
    let mut count = 0;
    for line in raw.lines() {
        let (number, message) = line.strip_prefix("stash@{")?.split_once("}: ")?;
        if number.is_empty() || !number.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let (branch, title) = message.split_once(": ")?;
        if !branch.starts_with("WIP on ") && !branch.starts_with("On ") {
            return None;
        }
        if prev != branch {
            writeln!(&mut out, "stash@{{n}} {branch}:").ok()?;
            prev = branch;
        }
        writeln!(&mut out, "{number}: {title}").ok()?;
        count += 1;
    }
    Some((out, count))
}

// Project paths and timings are facts. Share the parent of consecutive
// projects, and a duration only if it applies to each member of that group.
fn restore_item(line: &str) -> Option<(&str, &str, &str)> {
    let message = line.trim_start().strip_prefix("Restored ")?;
    let (path, timing) = message.rsplit_once(" (in ")?;
    let duration = timing.strip_suffix(").")?;
    if !duration.starts_with(|c: char| c.is_ascii_digit()) || path.is_empty() {
        return None;
    }
    let (parent, name) = path.split_at(path.rfind(['/', '\\']).map_or(0, |i| i + 1));
    (!name.is_empty()).then_some((parent, name, duration))
}

fn restore(raw: &str) -> Option<(String, usize)> {
    let mut out = String::from("[restore: + = Restored]\n");
    let mut lines = raw.lines().peekable();
    let mut count = 0;
    while let Some(line) = lines.next() {
        let Some((parent, name, duration)) = restore_item(line) else {
            writeln!(&mut out, "{line}").ok()?;
            continue;
        };
        let mut group = vec![(name, duration)];
        while let Some((next, name, time)) = lines.peek().and_then(|s| restore_item(s)) {
            if next != parent {
                break;
            }
            group.push((name, time));
            lines.next();
        }
        let shared = group.len() >= 3 && group.iter().all(|(_, time)| *time == duration);
        let grouped = group.len() >= 3 && !parent.is_empty();
        let n = group.len();
        count += n;
        if grouped || shared {
            write!(&mut out, "[{n} projects").ok()?;
            if grouped {
                write!(&mut out, " under {parent}").ok()?;
            }
            if shared {
                write!(&mut out, " ({duration} each)").ok()?;
            }
            out.push_str("]\n");
        }
        for (file, time) in group {
            let prefix = if grouped { "" } else { parent };
            write!(&mut out, "+ {prefix}{file}").ok()?;
            if !shared {
                write!(&mut out, " (in {time}).").ok()?;
            }
            out.push('\n');
        }
    }
    (count >= 2).then_some((out, count))
}

fn nix_search(raw: &str) -> Option<(String, usize)> {
    let mut out = String::new();
    let mut prev = "";
    let mut count = 0;
    let mut lines = raw.lines().peekable();
    while let Some(line) = lines.next() {
        let item = line
            .strip_prefix("* legacyPackages.")
            .and_then(|s| s.split_once('.'))
            .filter(|(system, package)| {
                !system.is_empty()
                    && !package.is_empty()
                    && system
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            });
        let Some((system, package)) = item else {
            writeln!(&mut out, "{line}").ok()?;
            if !line.starts_with("    ") {
                prev = "";
            }
            continue;
        };
        if system != prev {
            writeln!(&mut out, "[prefix legacyPackages.{system}.]").ok()?;
            prev = system;
        }
        out.push_str(package);
        if let Some(summary) = lines.peek().and_then(|s| s.strip_prefix("    ")) {
            write!(&mut out, " | {summary}").ok()?;
            lines.next();
        }
        out.push('\n');
        count += 1;
    }
    (count >= 2).then_some((out, count))
}

fn report(raw: &str, kind: &str) -> Option<(String, usize)> {
    match kind {
        "stash" => return stash(raw),
        "restore" => return restore(raw),
        "nix" => return nix_search(raw),
        _ => {}
    }
    let mut out = String::new();
    let mut changed = 0;
    if let Some(n) = kind.strip_prefix("counts-") {
        let columns = n.parse::<usize>().ok().filter(|n| (1..=5).contains(n))?;
        return counts(raw, columns);
    }
    let mut in_chunks = false;
    for line in raw.lines() {
        let t = line.trim_start();
        let next = match kind {
            "chunks" if chunk_header(line) => {
                in_chunks = true;
                line.to_owned()
            }
            "chunks" if in_chunks => match chunk_line(line) {
                Some(row) => row,
                None => {
                    in_chunks = false;
                    line.to_owned()
                }
            },
            "migrate" if t.starts_with("Applying migration ") => {
                format!("apply {}", t.strip_prefix("Applying migration ")?)
            }
            "migrate" if t == "└─ migration.sql" => "  migration.sql".into(),
            _ => line.to_owned(),
        };
        if next != line {
            changed += 1;
        }
        writeln!(&mut out, "{next}").ok()?;
    }
    if changed < 2 {
        return None;
    }
    Some((out, changed))
}

pub fn apply(request: &TransformRequest, variant: Option<&str>) -> TransformResponse {
    let kind = variant.unwrap_or("chunks");
    if request.exit_code != Some(0) || request.stdout.contains(['\x1b', '\0']) {
        return TransformResponse::keep(&request.filter, "non-clean-output");
    }
    let Some((out, changed)) = report(&request.stdout, kind) else {
        return TransformResponse::keep(&request.filter, "unrecognized-report");
    };
    finish_replace(
        request,
        out,
        request.stderr.clone(),
        json!({"format":kind,"changedRows":changed}),
        vec![LossItem {
            kind: "report-presentation".into(),
            count: changed,
            selector_hint: "lines:1:120".into(),
        }],
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_non_padding_data_and_unknown_rows() {
        assert_eq!(
            count_line("  213    9    82 some  file.ts", 3).unwrap(),
            ("213 9 82".to_owned(), "some  file.ts")
        );
        assert_eq!(
            chunk_line(" x.js       |  two  words    | 24.50 kB | 0002 ").unwrap(),
            "x.js|two  words|24.50 kB|0002"
        );
        assert!(report("first\nsecond\n", "migrate").is_none());
        let (migrations, _) = report(
            "Applying migration 新表\nApplying migration table-A\n",
            "migrate",
        )
        .unwrap();
        assert_eq!(migrations, "apply 新表\napply table-A\n");
        assert!(stash("stash@{0}: On topic: ok\nunrecognized").is_none());
        let (out, _) = report(
            "  Restored a (in 1 ms).\nwarning: package\n  Restored b (in 2 ms).",
            "restore",
        )
        .unwrap();
        assert!(out.contains("+ a (in 1 ms).\nwarning: package\n+ b (in 2 ms)."));
    }
}
