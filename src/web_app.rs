use std::borrow::Cow;
use std::io::{BufRead, BufReader, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::Command;

use anyhow::{Context, Result};

const JS: &str = "text/javascript; charset=utf-8";

/// The browser bundle, embedded at compile time. These are the only paths the
/// server answers; `routes_cover_every_referenced_file` keeps the list in step
/// with what the page loads.
const ASSETS: &[(&str, &str, &[u8])] = &[
    ("/index.html", "text/html; charset=utf-8", include_bytes!("../web/index.html")),
    ("/favicon.png", "image/png", include_bytes!("../web/favicon.png")),
    ("/css/app.css", "text/css; charset=utf-8", include_bytes!("../web/css/app.css")),
    ("/js/app.js", JS, include_bytes!("../web/js/app.js")),
    ("/js/base-maps.js", JS, include_bytes!("../web/js/base-maps.js")),
    ("/js/chart-frame.js", JS, include_bytes!("../web/js/chart-frame.js")),
    ("/js/errors.js", JS, include_bytes!("../web/js/errors.js")),
    ("/js/i18n.js", JS, include_bytes!("../web/js/i18n.js")),
    ("/js/media.js", JS, include_bytes!("../web/js/media.js")),
    ("/js/media-worker.js", JS, include_bytes!("../web/js/media-worker.js")),
    ("/js/modes.js", JS, include_bytes!("../web/js/modes.js")),
    ("/js/section-nav.js", JS, include_bytes!("../web/js/section-nav.js")),
    ("/js/review.js", JS, include_bytes!("../web/js/review.js")),
    ("/js/review-bench.js", JS, include_bytes!("../web/js/review-bench.js")),
    ("/js/review-writeback.js", JS, include_bytes!("../web/js/review-writeback.js")),
    ("/js/review-copy.js", JS, include_bytes!("../web/js/review-copy.js")),
    ("/js/review-grid.js", JS, include_bytes!("../web/js/review-grid.js")),
    ("/js/review-filters.js", JS, include_bytes!("../web/js/review-filters.js")),
    ("/js/review-clipboard.js", JS, include_bytes!("../web/js/review-clipboard.js")),
    ("/js/sheet.js", JS, include_bytes!("../web/js/sheet.js")),
    ("/js/side-tables.js", JS, include_bytes!("../web/js/side-tables.js")),
    ("/js/species.js", JS, include_bytes!("../web/js/species.js")),
    ("/js/species-info.js", JS, include_bytes!("../web/js/species-info.js")),
    ("/js/state.js", JS, include_bytes!("../web/js/state.js")),
    ("/js/time.js", JS, include_bytes!("../web/js/time.js")),
    ("/js/util.js", JS, include_bytes!("../web/js/util.js")),
    ("/js/video-frames.js", JS, include_bytes!("../web/js/video-frames.js")),
    ("/trap_info_export.js", JS, include_bytes!("../web/trap_info_export.js")),
    ("/vendor/leaflet.css", "text/css; charset=utf-8", include_bytes!("../web/vendor/leaflet.css")),
    ("/vendor/leaflet.js", JS, include_bytes!("../web/vendor/leaflet.js")),
    ("/vendor/mp4box.all.mjs", JS, include_bytes!("../web/vendor/mp4box.all.mjs")),
    ("/vendor/rolldown-runtime-w6R9maHv.mjs", JS, include_bytes!("../web/vendor/rolldown-runtime-w6R9maHv.mjs")),
    ("/vendor/styp-9TIZZDLN.mjs", JS, include_bytes!("../web/vendor/styp-9TIZZDLN.mjs")),
    ("/pkg/serval_charton_web.js", JS, include_bytes!("../web/pkg/serval_charton_web.js")),
    ("/pkg-review/caracal_review.js", JS, include_bytes!("../web/pkg-review/caracal_review.js")),
    (
        "/pkg-review/caracal_review_bg.wasm",
        "application/wasm",
        include_bytes!("../web/pkg-review/caracal_review_bg.wasm"),
    ),
    (
        "/pkg/serval_charton_web_bg.wasm",
        "application/wasm",
        include_bytes!("../web/pkg/serval_charton_web_bg.wasm"),
    ),
];

pub fn serve(bind: SocketAddr, open_browser: bool) -> Result<()> {
    let listener = TcpListener::bind(bind)
        .with_context(|| format!("failed to bind local web server on {bind}"))?;
    let local_addr = listener
        .local_addr()
        .context("failed to determine local web server address")?;
    let url = format!("http://{local_addr}/");

    println!("WASM explorer available at {url}");
    println!("Open this URL in your browser, or Ctrl-click the link to open it quickly.");
    println!("请在浏览器中打开这个地址，或按住 Ctrl 点击链接快速打开。");
    println!("Press Ctrl-C to stop the local server.");

    if open_browser {
        if let Err(error) = try_open_browser(&url) {
            eprintln!("warning: failed to open browser automatically: {error}");
        }
    }

    serve_connections(listener.incoming());
    Ok(())
}

// Accept at most four simultaneous connections. A speculative browser connection
// may wait for headers while another worker serves the page or its WASM.
fn serve_connections(connections: impl Iterator<Item = std::io::Result<TcpStream>> + Send) {
    let connections = std::sync::Mutex::new(connections);
    std::thread::scope(|scope| {
        for _ in 0..4 {
            scope.spawn(|| loop {
                let next = connections.lock().unwrap().next();
                match next {
                    Some(Ok(stream)) => {
                        if let Err(error) = handle_connection(stream) {
                            if !is_benign_disconnect(&error) {
                                eprintln!("request handling error: {error:#}");
                            }
                        }
                    }
                    Some(Err(error)) => eprintln!("incoming connection error: {error}"),
                    None => break,
                }
            });
        }
    });
}

/// A client closing its connection before we finish writing is normal browser
/// behaviour (parallel/speculative sockets), not a server error worth logging.
fn is_benign_disconnect(error: &anyhow::Error) -> bool {
    use std::io::ErrorKind;
    error.chain().any(|cause| {
        cause.downcast_ref::<std::io::Error>().is_some_and(|io| {
            matches!(
                io.kind(),
                ErrorKind::BrokenPipe | ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted
                    | ErrorKind::TimedOut | ErrorKind::WouldBlock
            )
        })
    })
}

fn handle_connection(mut stream: TcpStream) -> Result<()> {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(std::time::Duration::from_secs(15)))?;
    let mut request_line = String::new();
    {
        let mut reader = BufReader::new(&mut stream);
        reader
            .read_line(&mut request_line)
            .context("failed to read request line")?;

        // Drain the remaining request headers before responding. If we close
        // the socket while the client is still sending its headers, the OS can
        // reset the connection and truncate our response body (notably the
        // multi-megabyte WASM bundle).
        let mut header_line = String::new();
        loop {
            header_line.clear();
            let read = reader
                .read_line(&mut header_line)
                .context("failed to read request headers")?;
            if read == 0 || header_line == "\r\n" || header_line == "\n" {
                break;
            }
        }
    }

    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default();
    let raw_path = parts.next().unwrap_or("/");
    let path = raw_path.split('?').next().unwrap_or("/");

    let response = match method {
        "GET" | "HEAD" => route(path),
        _ => Response::method_not_allowed(),
    };

    write_response(&mut stream, method == "HEAD", response)
}

fn route(path: &str) -> Response<'static> {
    let path = if path == "/" { "/index.html" } else { path };
    ASSETS
        .iter()
        .find(|(asset, _, _)| *asset == path)
        .map_or_else(Response::not_found, |(_, content_type, body)| {
            Response::ok(content_type, body)
        })
}

fn write_response(stream: &mut TcpStream, head_only: bool, response: Response<'_>) -> Result<()> {
    let status_text = match response.status_code {
        200 => "OK",
        404 => "Not Found",
        405 => "Method Not Allowed",
        _ => "OK",
    };

    write!(
        stream,
        "HTTP/1.1 {} {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
        response.status_code,
        status_text,
        response.content_type,
        response.body.len()
    )
    .context("failed to write response headers")?;

    if !head_only {
        stream
            .write_all(&response.body)
            .context("failed to write response body")?;
    }

    stream.flush().context("failed to flush response")
}

fn try_open_browser(url: &str) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(url)
            .status()
            .context("failed to spawn macOS browser opener")?;
        return Ok(());
    }

    #[cfg(target_os = "windows")]
    {
        Command::new("cmd")
            .args(["/C", "start", "", url])
            .status()
            .context("failed to spawn Windows browser opener")?;
        return Ok(());
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(url)
            .status()
            .context("failed to spawn Linux browser opener")?;
        return Ok(());
    }

    #[allow(unreachable_code)]
    Ok(())
}

struct Response<'a> {
    status_code: u16,
    content_type: &'a str,
    body: Cow<'a, [u8]>,
}

impl<'a> Response<'a> {
    fn ok(content_type: &'a str, body: &'a [u8]) -> Self {
        Self {
            status_code: 200,
            content_type,
            body: Cow::Borrowed(body),
        }
    }

    fn not_found() -> Self {
        Self {
            status_code: 404,
            content_type: "text/plain; charset=utf-8",
            body: Cow::Borrowed(b"404 not found"),
        }
    }

    fn method_not_allowed() -> Self {
        Self {
            status_code: 405,
            content_type: "text/plain; charset=utf-8",
            body: Cow::Borrowed(b"405 method not allowed"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_connection_allows_another_request() {
        use std::io::Read;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let worker = std::thread::spawn(move || serve_connections(listener.incoming().take(2)));
        let idle = TcpStream::connect(address).unwrap();
        let mut active = TcpStream::connect(address).unwrap();
        active.set_read_timeout(Some(std::time::Duration::from_secs(2))).unwrap();
        active.write_all(b"GET /favicon.png HTTP/1.0\r\n\r\n").unwrap();
        let mut response = Vec::new();
        active.read_to_end(&mut response).unwrap();
        assert!(response.starts_with(b"HTTP/1.1 200 OK"));
        assert!(response.ends_with(include_bytes!("../web/favicon.png")));
        drop(idle);
        worker.join().unwrap();
    }

    /// Every file the page loads must be embedded, or the offline build breaks
    /// while the hosted one works. Scans `src`/`href` in index.html and the
    /// relative imports of each module, resolved against the importing file.
    #[test]
    fn routes_cover_every_referenced_file() {
        let mut pending = vec!["/index.html".to_string()];
        let mut seen = Vec::new();
        while let Some(path) = pending.pop() {
            if seen.contains(&path) {
                continue;
            }
            let response = route(&path);
            assert_eq!(response.status_code, 200, "{path} is not served");
            let dir = &path[..path.rfind('/').unwrap() + 1];
            let text = String::from_utf8_lossy(&response.body).into_owned();
            if path.ends_with(".html") || (path.ends_with(".js") || path.ends_with(".mjs")) && !path.starts_with("/vendor/leaflet") {
                for reference in relative_references(&text) {
                    pending.push(resolve(dir, &reference));
                }
            }
            seen.push(path);
        }
        // The wasm files are fetched by the generated glue, not imported.
        assert_eq!(route("/pkg/serval_charton_web_bg.wasm").status_code, 200);
        assert_eq!(route("/pkg-review/caracal_review_bg.wasm").status_code, 200);
        assert!(seen.contains(&"/js/review.js".to_string()));
        assert!(seen.contains(&"/vendor/styp-9TIZZDLN.mjs".to_string()));
        assert!(seen.contains(&"/js/species.js".to_string()));
        assert!(seen.contains(&"/vendor/leaflet.js".to_string()));
    }

    #[test]
    fn unknown_paths_are_not_found() {
        assert_eq!(route("/").status_code, 200);
        assert_eq!(route("/js/").status_code, 404);
        assert_eq!(route("/../Cargo.toml").status_code, 404);
    }

    fn relative_references(text: &str) -> Vec<String> {
        let mut found = Vec::new();
        for marker in ["src=\"", "href=\"", "from \"", "import(\"", "new URL(\""] {
            for (index, _) in text.match_indices(marker) {
                let rest = &text[index + marker.len()..];
                let value = &rest[..rest.find('"').unwrap_or(0)];
                if value.starts_with("./") || value.starts_with("../") {
                    found.push(value.to_string());
                }
            }
        }
        found
    }

    fn resolve(dir: &str, reference: &str) -> String {
        let mut parts: Vec<&str> = dir.split('/').filter(|part| !part.is_empty()).collect();
        for part in reference.split('/') {
            match part {
                "." => {}
                ".." => {
                    parts.pop();
                }
                other => parts.push(other),
            }
        }
        format!("/{}", parts.join("/"))
    }
}
