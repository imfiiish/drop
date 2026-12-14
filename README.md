# drop

A tiny, dependency-free file drop. Drag files into the browser, get a link, share it.

- **Zero dependencies** — one Node.js file, plain HTML/CSS/JS front end
- **Drag, drop, paste, or browse** — multiple files, per-file progress
- **Share links** — `/f/<id>/<name>`, streamed downloads with `Range` support (resumable, seekable video)
- **Preview thumbnails** for images, colour-coded tiles for everything else
- **Safe by design** — random IDs, streamed size limits, no user-controlled paths, `nosniff` + sandboxed file responses

## Run

```bash
npm start              # http://localhost:3000
npm run dev            # same, with auto-reload
```

Windows / no npm:

```bash
node server.js
```

Uploads are stored in `./data` (blobs + JSON sidecars). Delete that folder to wipe everything.

## Configure

| Env            | Default    | Meaning                                              |
| -------------- | ---------- | ---------------------------------------------------- |
| `PORT`         | `3000`     | Port to listen on                                    |
| `HOST`         | `0.0.0.0`  | Bind address                                         |
| `DATA_DIR`     | `./data`   | Storage directory                                    |
| `MAX_FILE_SIZE`| `2 GiB`    | Per-file limit, in bytes                             |
| `MAX_STORAGE`  | `20 GiB`   | Total storage limit, in bytes                        |
| `PUBLIC_URL`   | _(auto)_   | Base URL used in returned `shareUrl` values          |

```bash
PORT=8080 DATA_DIR=/srv/drop MAX_FILE_SIZE=5368709120 npm start
```

## API

| Method   | Path                    | Notes                                                        |
| -------- | ----------------------- | ------------------------------------------------------------ |
| `GET`    | `/api/files`            | `{ files, totalBytes, maxStorage, maxFileSize }`             |
| `GET`    | `/api/config`           | `{ maxFileSize, maxStorage }`                                |
| `POST`   | `/api/upload?name=…`    | Raw request body. Optional `type` (MIME)                     |
| `GET`    | `/f/:id/:name`          | Download/preview. `?download=1` forces attachment            |
| `DELETE` | `/api/files/:id`        | Delete blob + metadata                                       |

```bash
# upload
curl -X POST --data-binary @photo.jpg \
  'http://localhost:3000/api/upload?name=photo.jpg&type=image/jpeg'

# list, then download
curl -s localhost:3000/api/files | jq
curl -OJ 'localhost:3000/f/<id>/photo.jpg?download=1'
```

## Notes

- There is **no authentication**: anyone who can reach the server can list, download, and delete files. Put it behind a reverse proxy with auth, a VPN, or a private network if that matters.
- Share links use unguessable random IDs, but the file list endpoint is public by design.
- Designed to sit behind nginx/Caddy for TLS. Limit request body size at the proxy too (`client_max_body_size`), and keep `DATA_DIR` on a disk with room to spare.
- Browsers only expose clipboard APIs on HTTPS or `localhost`; elsewhere the copy button falls back to a selectable URL toast.
