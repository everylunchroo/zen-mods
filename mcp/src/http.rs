//! Minimal HTTP/1.1 client for the loopback bridge: one POST per connection, no dependencies.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const IO_TIMEOUT: Duration = Duration::from_secs(120);
const HEADER_END: &[u8] = b"\r\n\r\n";

/// A parsed HTTP response: status code and body bytes.
#[derive(Debug, PartialEq)]
pub struct Response {
    pub status: u16,
    pub body: Vec<u8>,
}

/// Sends `body` as JSON to `http://127.0.0.1:{port}/rpc` and returns the response.
pub fn post_json(port: u16, token: &str, body: &str) -> Result<Response, String> {
    let address = SocketAddr::from((Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, CONNECT_TIMEOUT)
        .map_err(|error| format!("cannot reach Zen on port {port}: {error}"))?;
    stream.set_read_timeout(Some(IO_TIMEOUT)).map_err(|error| error.to_string())?;
    stream.set_write_timeout(Some(IO_TIMEOUT)).map_err(|error| error.to_string())?;
    stream.set_nodelay(true).map_err(|error| error.to_string())?;

    let head = format!(
        "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAuthorization: Bearer {token}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    stream
        .write_all(head.as_bytes())
        .and_then(|()| stream.write_all(body.as_bytes()))
        .map_err(|error| format!("could not send the request to Zen: {error}"))?;

    parse_response(&read_all(&mut stream)?)
}

/// Reads until the server closes the connection. A reset after data arrived still counts as the end.
fn read_all(stream: &mut TcpStream) -> Result<Vec<u8>, String> {
    let mut raw = Vec::with_capacity(16 * 1024);
    match stream.read_to_end(&mut raw) {
        Ok(_) => Ok(raw),
        Err(_) if find(&raw, HEADER_END).is_some() => Ok(raw),
        Err(error) => Err(format!("Zen closed the connection early: {error}")),
    }
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

/// Splits a raw HTTP response into status and body, honouring Content-Length when present.
pub fn parse_response(raw: &[u8]) -> Result<Response, String> {
    let split = find(raw, HEADER_END).ok_or("Zen sent an incomplete HTTP response")?;
    let head = std::str::from_utf8(&raw[..split]).map_err(|_| "Zen sent unreadable HTTP headers")?;
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|line| line.split(' ').nth(1))
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or("Zen sent an HTTP response without a status code")?;
    let length = lines
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .and_then(|(_, value)| value.trim().parse::<usize>().ok());
    let rest = &raw[split + HEADER_END.len()..];
    let body = match length {
        Some(length) if length <= rest.len() => &rest[..length],
        _ => rest,
    };
    Ok(Response { status, body: body.to_vec() })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_status_and_body_without_length() {
        let response = parse_response(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"result\":1}").unwrap();
        assert_eq!(response, Response { status: 200, body: b"{\"result\":1}".to_vec() });
    }

    #[test]
    fn honours_content_length() {
        let response = parse_response(b"HTTP/1.1 403 Error\r\ncontent-length: 2\r\n\r\n{}trailing").unwrap();
        assert_eq!(response, Response { status: 403, body: b"{}".to_vec() });
    }

    #[test]
    fn rejects_truncated_response() {
        assert!(parse_response(b"HTTP/1.1 200 OK\r\nConnection: close").is_err());
    }

    #[test]
    fn rejects_missing_status() {
        assert!(parse_response(b"garbage\r\n\r\n").is_err());
    }

    #[test]
    fn reports_unreachable_port() {
        // Port 1 on loopback is never the bridge.
        assert!(post_json(1, "token", "{}").unwrap_err().contains("cannot reach Zen"));
    }
}
