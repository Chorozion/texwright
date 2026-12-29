---
title: "texwright over HTTP, from JavaScript and from Python"
author: SOPHIA XT LLC
lang: en
theme: modern
page-numbers: right
number-sections: true
---

# Start a server {#sec:start}

~~~sh
texwright serve
~~~

It listens on `127.0.0.1:8787`, for programs on the same computer. The REST API is under `/v1` and MCP is at `/mcp`. `GET /v1/openapi.json` describes the API for code generators.

Table: Server options {#tbl:options}

| Option | What it does |
|:--|:--|
| `--port 9000` | Another port; `0` picks a free one |
| `--host 0.0.0.0` | Let other computers in. Refused without a token |
| `--token-file token.txt` | Callers send `Authorization: Bearer <token>`. `TEXWRIGHT_TOKEN` works too |
| `--allow-origin https://app.example.com` | Let a web page from there call it |
| `--allow-host docs.example.com` | Answer to this name, behind a proxy |
| `--public-url https://docs.example.com` | The address to put in download links |
| `--timeout 30` | Seconds one conversion may take |

The server speaks plain HTTP. On a public address, put it behind a proxy that does TLS. It has one token and no user accounts, so it suits your own programs and a private network. A service for the public also needs sign-in and rate limits in front of it.

# What a request holds {#sec:request}

~~~sh
curl http://127.0.0.1:8787/v1/render -H "Content-Type: application/json" -H "Accept: application/pdf" -d '{"source": "# Report\n\n$a^2$"}' -o report.pdf
~~~

Send the document as `source` and what it uses as `files`: text as a string, anything else as `{"base64": "..."}`. Names are relative, and folders are fine. A document can't read files of the server, and nothing is fetched from the web. Every request gets a temporary folder that is deleted when the answer is sent.

Table: Calls {#tbl:calls}

| Call | Answer |
|:--|:--|
| `POST /v1/render` | The document in `file.base64`, or the bare file when `Accept` names its type |
| `POST /v1/check` | Diagnostics only |
| `POST /v1/repair` | The corrected `source`, the fixes made, and the document when no errors are left |
| `POST /v1/preview` | Pages or slides as PNG |
| `POST /v1/report` | Pass or fail, a score, and each problem on the drawn pages with its place |
| `POST /v1/outline` | Headings, figures, tables and references in order |
| `GET /v1/templates/memo` | A starter document |
| `GET /v1/health` | Whether it is up, and its version |

A document with errors still gets status 200, with `ok: false` and the diagnostics. The 4xx and 5xx statuses mean that the request itself went wrong, and carry `error.code` and `error.message`. On 503 the server is busy; try again after the seconds in `Retry-After`.

# JavaScript {#sec:js}

~~~js
import { Texwright } from "texwright/client";

const tw = new Texwright();                    // http://127.0.0.1:8787
const r = await tw.render("# Report", { to: "docx", brand: "acme", files: { "acme.yaml": brandText } });
if (r.ok) await writeFile("report.docx", r.bytes);
for (const d of r.diagnostics) console.log(d.line, d.code, d.message, d.hint);
~~~

The client is one file on `fetch`, so it also runs in browsers, Deno and Bun. In Node you may not need a server at all: `import { convert } from "texwright"` runs the engine in your own process.

# Python {#sec:python}

~~~python
from pathlib import Path
from texwright import Texwright

with Texwright() as tw:
    r = tw.render(Path("report.md").read_text("utf-8"), to="pptx")
    if r.ok:
        r.save("report.pptx")
    for d in r.diagnostics:
        print(d)
~~~

`Texwright()` starts a private server and stops it at the end of the block. `Texwright(url=..., token=...)` uses one that is running. The package is in `sdk/python` and needs nothing outside the standard library.

# MCP over HTTP {#sec:mcp}

Point a client at `http://127.0.0.1:8787/mcp`. Each session has a private workspace folder, which is deleted after thirty minutes without a call. The tools are the ones `texwright mcp` has. A rendered file also comes with a `url`, good for an hour, because the caller can't open the server's folder.
