pub use crate::primitives::path_runs::Format;
use crate::primitives::text::finish_replace;
use crate::protocol::{TransformRequest, TransformResponse};
use serde_json::json;

// Bare ls prints the names without a directory prefix. Share a single
// extension only when every row can be reconstructed literally, including
// duplicated names, inner dots, and a missing final line terminator.
fn flat_list(input: &str) -> Option<String> {
    let eol = if input.contains("\r\n") { "\r\n" } else { "\n" };
    let (_, ext) = input.lines().next()?.rsplit_once('.')?;
    if !(1..=16).contains(&ext.len()) || !ext.bytes().all(|c| c.is_ascii_alphanumeric()) {
        return None;
    }
    let suffix = format!(".{ext}");
    let mut out = format!("[paths: append {suffix} to each row]{eol}");
    for row in input.split_inclusive('\n') {
        let body = row.strip_suffix(eol).unwrap_or(row);
        let name = body.strip_suffix(&suffix)?;
        if name.is_empty()
            || name.trim() != name
            || name.starts_with(['@', '['])
            || name.contains(['/', '\\', ':', '"'])
            || name.chars().any(char::is_control)
        {
            return None;
        }
        out.push_str(name);
        if body.len() != row.len() {
            out.push_str(eol);
        }
    }
    Some(out)
}

pub fn apply_ls(request: &TransformRequest) -> TransformResponse {
    checked(request, |s| {
        flat_list(s).or_else(|| Format::Files.compact(s))
    })
}

pub fn apply(request: &TransformRequest, format: Format) -> TransformResponse {
    checked(request, |s| format.compact(s))
}

fn checked(
    request: &TransformRequest,
    pack: impl FnOnce(&str) -> Option<String>,
) -> TransformResponse {
    if request.exit_code != Some(0) || !request.stderr.is_empty() {
        return TransformResponse::keep(&request.filter, "non-clean-output");
    }
    let Some(packed) = pack(&request.stdout) else {
        return TransformResponse::keep(&request.filter, "ambiguous-path-output");
    };
    let before = request.stdout.len();
    let saved = before.saturating_sub(packed.len());
    if saved < 80 || saved * 100 < before * 15 {
        return TransformResponse::keep(&request.filter, "insufficient-path-gain");
    }
    finish_replace(
        request,
        packed,
        String::new(),
        json!({ "lossless": true, "format": request.filter }),
        Vec::new(),
    )
}
