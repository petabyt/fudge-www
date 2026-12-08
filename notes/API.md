# Bug Reporter — API spec

Minimal bug-report collection service running on Cloudflare Workers at
`https://bugreporter.danielc.dev`.

Every JSON error response has the shape `{"ok":false,"error":"<message>"}`.

## POST /report — submit a bug report

Open endpoint (no auth). Rate limit: **10 reports per client IP per UTC day**.

### Request

`Content-Type: application/json`

| Field | Type | Required | Description |
|---|---|---|---|
| `app` | string | yes | Application name; groups reports. Sanitized to `[A-Za-z0-9._-]` for storage (other chars become `_`). |
| `os` | string | yes | OS name / version string. |
| `log` | string | yes | Verbose log text. Bodies up to 4 MB are accepted. |
| *(anything else)* | any | no | Extra fields are preserved verbatim in the stored report and in downloads. |

Example:

```
curl -X POST https://bugreporter.danielc.dev/report \
  -H 'Content-Type: application/json' \
  -H 'User-Agent: myapp-reporter/1.0' \
  -d '{"app":"myapp","os":"Windows 11 23H2","log":"<verbose log>","version":"1.2.3"}'
```

### Responses

| Status | Body | Meaning |
|---|---|---|
| 201 | `{"ok":true,"id":"abcd1234","key":"reports/myapp/1789167621481-abcd1234.json"}` | Report stored |
| 400 | `{"ok":false,"error":"invalid JSON"}` | Malformed body, body is not an object, or missing/empty `app`, `os`, `log` |
| 413 | `{"ok":false,"error":"report too large"}` | Body exceeds 4 MB |
| 429 | `{"ok":false,"error":"daily limit of 10 reports from this IP reached"}` | Rate limited; resets at 00:00 UTC |

### Stored report shape

Reports are stored in R2 as `reports/{app}/{ms}-{id}.json` and returned verbatim by `/download`:

```
{
  "version": "1.2.3",
  "id": "abcd1234",
  "received_at": "2026-09-11T22:59:00.000Z",
  "ip": "203.0.113.7",
  "app": "myapp",
  "os": "Windows 11 23H2",
  "log": "<verbose log>"
}
```

### Notes

- Send a custom `User-Agent` header from scripts — Cloudflare bot protection may reject default scripting UAs (e.g. `Python-urllib`) with error 1010 before the request reaches the worker.
- The rate limit is eventually consistent: a tightly parallel burst may slightly exceed 10.
- Quota is consumed only by reports that pass validation.

## POST /feedback — submit user feedback

Open endpoint (no auth). Rate limit: **10 submissions per client IP per UTC
day, shared with `POST /report`** (one combined quota).

### Request

`Content-Type: application/json`

| Field | Type | Required | Description |
|---|---|---|---|
| `app` | string | yes | Application name; groups feedback. Sanitized to `[A-Za-z0-9._-]` for storage (other chars become `_`). |
| `os` | string | yes | OS name / version string. |
| `description` | string | yes | The feedback text. Bodies up to 4 MB are accepted. |
| *(anything else)* | any | no | Extra fields are preserved verbatim in the stored feedback. |

Example:

```
curl -X POST https://bugreporter.danielc.dev/feedback \
  -H 'Content-Type: application/json' \
  -H 'User-Agent: myapp-reporter/1.0' \
  -d '{"app":"myapp","os":"Windows 11 23H2","description":"Love the new sidebar!","version":"1.2.3"}'
```

### Responses

| Status | Body | Meaning |
|---|---|---|
| 201 | `{"ok":true,"id":"abcd1234","key":"feedback/myapp/1789167621481-abcd1234.json"}` | Feedback stored |
| 400 | `{"ok":false,"error":"invalid JSON"}` | Malformed body, body is not an object, or missing/empty `app`, `os`, `description` |
| 413 | `{"ok":false,"error":"feedback too large"}` | Body exceeds 4 MB |
| 429 | `{"ok":false,"error":"daily limit of 10 feedback submissions from this IP reached"}` | Rate limited; resets at 00:00 UTC |

### Stored feedback shape

Feedback is stored in R2 as `feedback/{app}/{ms}-{id}.json`:

```
{
  "version": "1.2.3",
  "id": "abcd1234",
  "received_at": "2026-09-11T22:59:00.000Z",
  "ip": "203.0.113.7",
  "app": "myapp",
  "os": "Windows 11 23H2",
  "description": "<feedback text>"
}
```

### Notes

- Feedback appears in the `/admin` dashboard below the bug reports, with its
  own Delete / Clear-all controls.
- Feedback is **not** included in `GET /download`; there is no bulk download
  for feedback.
- Rate-limit quota is shared with `/report` and consumed only by submissions
  that pass validation.

## GET /download — bulk download (NDJSON)

```
GET /download?key=KEY[&app=NAME]
```

- Auth: `?key=KEY` query param **or** `Authorization: Bearer KEY` header, where `KEY` is the worker's `ADMIN_KEY` secret.
- Streams every stored report as **NDJSON** — one JSON report object per line, oldest first.
- `&app=NAME` restricts the download to reports of a single app.
- Response headers: `Content-Type: application/x-ndjson`, `Content-Disposition: attachment; filename="bug-reports.ndjson"`.
- `401 {"ok":false,"error":"invalid key"}` on a missing or wrong key.
- Feedback submissions are excluded; only `reports/` objects are streamed.

Example:

```
curl -s 'https://bugreporter.danielc.dev/download?key=SECRET' -o reports.ndjson
jq -r '.log' < reports.ndjson
```
