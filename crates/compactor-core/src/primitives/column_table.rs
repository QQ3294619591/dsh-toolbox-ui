#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColumnTable {
    pub preamble: Vec<String>,
    pub headers: Vec<String>,
    pub rows: Vec<Vec<String>>,
    // Inferred/missing cells still use the old presentation with recall.
    // Only an unambiguous column count can support whole-table facts.
    aligned: bool,
}

pub fn split_multi_space_cells(line: &str) -> Vec<(usize, String)> {
    if line.contains('\t') {
        let mut out = Vec::new();
        let mut char_offset = 0usize;
        for part in line.split('\t') {
            let trimmed = part.trim();
            if !trimmed.is_empty() {
                out.push((char_offset, trimmed.to_string()));
            }
            char_offset += part.chars().count() + 1;
        }
        return out;
    }
    let bytes = line.as_bytes();
    let mut out = Vec::new();
    let mut idx = 0usize;
    let mut char_col = 0usize;
    while idx < bytes.len() && bytes[idx] == b' ' {
        idx += 1;
        char_col += 1;
    }
    while idx < bytes.len() {
        let start = idx;
        let start_col = char_col;
        let mut end = idx;
        while end < bytes.len() {
            if bytes[end] == b' ' {
                let mut sp = end;
                while sp < bytes.len() && bytes[sp] == b' ' {
                    sp += 1;
                }
                if sp - end >= 2 || sp == bytes.len() {
                    break;
                }
                end = sp;
                continue;
            }
            let ch = line[end..].chars().next().unwrap();
            end += ch.len_utf8();
        }
        let cell = line[start..end].trim();
        if !cell.is_empty() {
            out.push((start_col, cell.to_string()));
        }
        char_col += line[start..end].chars().count();
        idx = end;
        while idx < bytes.len() && bytes[idx] == b' ' {
            idx += 1;
            char_col += 1;
        }
    }
    out
}

fn is_separator_line(trimmed: &str) -> bool {
    !trimmed.is_empty()
        && trimmed.chars().all(|ch| {
            matches!(
                ch,
                '-' | '='
                    | '─'
                    | '━'
                    | '┌'
                    | '┬'
                    | '┐'
                    | '├'
                    | '┼'
                    | '┤'
                    | '└'
                    | '┴'
                    | '┘'
                    | '+'
                    | '|'
                    | ' '
            )
        })
}

pub fn parse_column_table(lines: &[&str], expected_first_headers: &[&str]) -> Option<ColumnTable> {
    let mut header_idx: Option<usize> = None;
    let mut header_spans: Vec<(usize, String)> = Vec::new();
    let mut preamble: Vec<String> = Vec::new();

    for (idx, &raw) in lines.iter().enumerate() {
        let trimmed = raw.trim();
        if trimmed.is_empty() || is_separator_line(trimmed) {
            continue;
        }
        let cells = split_multi_space_cells(raw);
        if cells.len() >= 2 {
            let first_upper = cells[0].1.to_ascii_uppercase();
            if expected_first_headers
                .iter()
                .any(|expected| first_upper == *expected || first_upper.starts_with(expected))
            {
                header_idx = Some(idx);
                header_spans = cells;
                break;
            }
        }
        preamble.push(trimmed.to_string());
    }

    let start_idx = header_idx?;
    let col_count = header_spans.len();
    let header_is_tab = lines[start_idx].contains('\t');
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut aligned = !header_is_tab || lines[start_idx].split('\t').count() == col_count;

    for &raw in &lines[start_idx + 1..] {
        let trimmed = raw.trim();
        if trimmed.is_empty() || is_separator_line(trimmed) {
            continue;
        }
        // Bound the rectangular representation even when most cells are missing.
        // Preserve the source if padding would exceed the per-table budget.
        const MAX_CELLS: usize = 128 * 1024;
        if rows.len() >= MAX_CELLS / col_count {
            return None;
        }
        aligned &= header_is_tab == raw.contains('\t');
        if header_is_tab && raw.contains('\t') {
            let mut row: Vec<String> = raw.split('\t').map(|s| s.trim().to_string()).collect();
            aligned &= row.len() == col_count;
            while row.len() < col_count {
                row.push(String::new());
            }
            if row.len() > col_count {
                let tail = row[col_count - 1..].join(" ");
                row.truncate(col_count - 1);
                row.push(tail.trim().to_string());
            }
            rows.push(row);
            continue;
        }

        let split_cells = split_multi_space_cells(raw);
        if split_cells.len() == col_count {
            rows.push(split_cells.into_iter().map(|(_, text)| text).collect());
            continue;
        }

        aligned = false;
        let mut row = vec![String::new(); col_count];
        if split_cells.is_empty() {
            continue;
        }
        for (cell_start, cell_text) in split_cells {
            let mut best_col = 0usize;
            for (col_idx, (h_start, _)) in header_spans.iter().enumerate() {
                if cell_start + 2 >= *h_start {
                    best_col = col_idx;
                } else {
                    break;
                }
            }
            if row[best_col].is_empty() {
                row[best_col] = cell_text;
            } else {
                row[best_col].push(' ');
                row[best_col].push_str(&cell_text);
            }
        }
        rows.push(row);
    }

    if rows.is_empty() {
        return None;
    }
    Some(ColumnTable {
        preamble,
        headers: header_spans.into_iter().map(|(_, text)| text).collect(),
        rows,
        aligned,
    })
}

// A repeated column can be stated once, but only if we can name it and
// prove it for every row. Preserve order, duplicate rows, varying values,
// warnings and an explicit original-output recovery path (ADR 0032).
fn shared_columns(table: &ColumnTable) -> Option<(Vec<usize>, String)> {
    if !table.aligned || table.rows.len() < 4 || table.headers.len() > 40 {
        return None;
    }
    for (i, header) in table.headers.iter().enumerate() {
        if header.contains(['|', '='])
            || table.headers[..i]
                .iter()
                .any(|k| k.eq_ignore_ascii_case(header))
        {
            return None;
        }
    }
    if table
        .rows
        .iter()
        .flatten()
        .any(|v| v.is_empty() || v.contains('|'))
    {
        return None;
    }
    let mut visible = Vec::new();
    let mut fixed = Vec::new();
    let mut saved_per_row = 0;
    for (i, name) in table.headers.iter().enumerate() {
        let value = &table.rows[0][i];
        if table.rows[1..].iter().all(|row| &row[i] == value) {
            fixed.push(format!("{name}={value}"));
            saved_per_row += value.len() + 3;
        } else {
            visible.push(i);
        }
    }
    if visible.is_empty() || fixed.is_empty() {
        return None;
    }
    let common = format!("[all rows] {}\n", fixed.join(" | "));
    (saved_per_row * table.rows.len() >= common.len() + 80).then_some((visible, common))
}

pub fn render_compact_table(prefix: &str, table: &ColumnTable) -> String {
    let mut out = String::new();
    for line in &table.preamble {
        out.push_str(line);
        out.push('\n');
    }
    let (visible, common) = shared_columns(table)
        .unwrap_or_else(|| ((0..table.headers.len()).collect(), String::new()));
    let headers = visible
        .iter()
        .map(|&i| table.headers[i].as_str())
        .collect::<Vec<_>>();
    out.push_str(&format!(
        "{prefix} ({} rows): {}\n",
        table.rows.len(),
        headers.join(" | ")
    ));
    out.push_str(&common);
    for row in &table.rows {
        let mut end = visible.len();
        while end > 1 && row[visible[end - 1]].is_empty() {
            end -= 1;
        }
        let joined = visible[..end]
            .iter()
            .map(|&i| {
                if row[i].is_empty() {
                    "-"
                } else {
                    row[i].as_str()
                }
            })
            .collect::<Vec<_>>()
            .join(" | ");
        out.push_str(&joined);
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn avoids_expanding_sparse_tables_disproportionately() {
        // A few kilobytes of sparse text should not create millions of empty cells.
        let header = format!("NAME{}", "  ITEM".repeat(127));
        let mut input = vec![header.as_str()];
        input.extend(std::iter::repeat_n("one", 1025));
        assert!(parse_column_table(&input, &["NAME"]).is_none());
        assert!(parse_column_table(&input[..4], &["NAME"]).is_some());
    }
}
