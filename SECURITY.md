# Security and privacy

Local opens use File.slice in a dedicated worker. No file upload endpoint, telemetry collector or proxy exists. Loading the public demo contacts GitHub Pages. A remote open sends direct anonymous requests to the chosen server, exposing the client IP and requested URL to that server. Use trusted public URLs. Avoid tokens in URLs. The server must allow the app origin and expose Content-Range and preferably ETag. Browsers can block HTTP mixed content. Trace exports contain local filenames, bounds, camera positions and picks. Inspect them before sharing.

Serve the built files through the loopback launcher. It checks Host, resolves paths under dist, permits GET and HEAD and rejects invalid ranges. Do not expose a Vite development server to the network. Public hosting is static and does not inherit launcher response headers.

Malformed inputs can still exhaust browser or driver resources. Limits cover source requests, decoded records, hierarchy growth and app-owned point buffers. The WASM codec and browser have additional allocations. LASzip payloads have no per-chunk integrity guarantee. Use trusted data and verify checksums independently. Close the scan after unexpected behavior.

Report reproducible problems privately to the maintainer through GitHub private vulnerability reporting when available. Omit private files, URLs, secrets and raw traces from public issues.
