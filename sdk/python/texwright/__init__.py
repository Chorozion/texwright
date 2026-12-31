"""texwright from Python: documents, slides and Office files from Markdown, LaTeX or JSON.

    from texwright import Texwright

    with Texwright() as tw:                        # starts a private local server
        r = tw.render("# Report\\n\\nText.", to="docx")
        if r.ok:
            r.save("report.docx")
        for d in r.diagnostics:
            print(d.line, d.code, d.message, d.hint)

    tw = Texwright(url="https://docs.example.com", token=...)   # or use one that is running

Standard library only. The typesetting happens in the texwright command (Node 20 or newer);
without `url` this module runs it as a child process, on this computer only, behind a token made
for the occasion, and stops it at the end.

Problems in a document come back in `diagnostics` and are never raised. What is raised is a
TexwrightError: the server can't be reached or started, refused the request, or failed.

@author Thomas G. and Sophia, SOPHIA XT LLC (sophiaxt.com)
"""

from __future__ import annotations

import atexit
import base64
import json
import os
import re
import secrets
import shutil
import subprocess
import threading
import time
import urllib.error
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Sequence, Union

__version__ = "0.6.1"
__all__ = ["Texwright", "TexwrightError", "Diagnostic", "Fix", "Result", "Page"]

FileContent = Union[str, bytes, "os.PathLike[str]"]


class TexwrightError(Exception):
    """The server can't be reached or started, refused the request, or failed."""

    def __init__(self, message: str, code: str, status: int = 0):
        super().__init__(message)
        #: The server's name for it ("busy", "bad_request"), or "unreachable", "timeout", "not_installed".
        self.code = code
        #: HTTP status; 0 when there was no answer.
        self.status = status


@dataclass(frozen=True)
class Fix:
    """Replace `old` with `new` at `line`, `col`; `safe` ones can be applied unseen."""

    old: str
    new: str
    line: int = 0
    col: int = 0
    safe: bool = False
    file: Optional[str] = None


@dataclass(frozen=True)
class Diagnostic:
    code: str
    severity: str
    message: str
    file: Optional[str] = None
    line: Optional[int] = None
    col: Optional[int] = None
    hint: Optional[str] = None
    fix: Optional[Fix] = None

    def __str__(self) -> str:
        where = f"{self.file or ''}:{self.line}: " if self.line else ""
        return f"{where}{self.severity} {self.code}: {self.message}" + (f" ({self.hint})" if self.hint else "")


@dataclass(frozen=True)
class Page:
    page: int
    width: int
    height: int
    png: bytes = field(repr=False)

    def save(self, path: "Union[str, os.PathLike[str]]") -> Path:
        out = Path(path)
        out.write_bytes(self.png)
        return out


@dataclass(frozen=True)
class Result:
    """What a call returned. `ok` is False when the document has errors."""

    ok: bool
    diagnostics: List[Diagnostic]
    #: The rendered document; None when nothing was made.
    data: Optional[bytes] = field(default=None, repr=False)
    mime: Optional[str] = None
    pages: Optional[int] = None
    #: Where headings, figures, tables, equations and theorems landed.
    placement: List[Dict[str, Any]] = field(default_factory=list, repr=False)
    #: `preview`: the pictures.
    images: List[Page] = field(default_factory=list)
    #: `repair`: the corrected document, and the fixes made.
    source: Optional[str] = field(default=None, repr=False)
    fixed: List[Fix] = field(default_factory=list)
    #: `outline`: what is where.
    outline: Optional[Dict[str, Any]] = field(default=None, repr=False)
    #: `report`: score, pass, and every finding with its page and box.
    report: Optional[Dict[str, Any]] = field(default=None, repr=False)

    @property
    def errors(self) -> List[Diagnostic]:
        return [d for d in self.diagnostics if d.severity == "error"]

    @property
    def warnings(self) -> List[Diagnostic]:
        return [d for d in self.diagnostics if d.severity == "warning"]

    def save(self, path: "Union[str, os.PathLike[str]]") -> Path:
        if self.data is None:
            raise ValueError("nothing was rendered; look at .errors")
        out = Path(path)
        out.write_bytes(self.data)
        return out


def _known(cls: type, value: Mapping[str, Any]) -> Dict[str, Any]:
    """The fields this version knows; a newer server may send more."""
    return {k: v for k, v in value.items() if k in cls.__dataclass_fields__}  # type: ignore[attr-defined]


def _fix(value: Mapping[str, Any]) -> Fix:
    return Fix(**_known(Fix, value))


def _diagnostic(value: Mapping[str, Any]) -> Diagnostic:
    known = _known(Diagnostic, value)
    if known.get("fix"):
        known["fix"] = _fix(known["fix"])
    return Diagnostic(**known)


def _files(files: Optional[Mapping[str, FileContent]]) -> Optional[Dict[str, Any]]:
    """Text as it is, bytes as base64; a Path is read here."""
    if files is None:
        return None
    out: Dict[str, Any] = {}
    for name, value in files.items():
        if isinstance(value, os.PathLike):
            value = Path(value).read_bytes()
        out[name] = value if isinstance(value, str) else {"base64": base64.b64encode(value).decode("ascii")}
    return out


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the token to another address."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        return None


class Texwright:
    """A texwright server: a running one at `url`, or a private one started on the first call.

    `command` is how to run texwright when it isn't on PATH, for example
    ["node", "C:/tools/texwright/dist/cli.mjs"].
    """

    def __init__(
        self,
        url: Optional[str] = None,
        token: Optional[str] = None,
        *,
        command: Optional[Sequence[str]] = None,
        timeout: float = 120.0,
        retries: int = 3,
    ):
        self._url = url.rstrip("/") if url else None
        self._token = token
        self._command = list(command) if command else None
        self._timeout = timeout
        self._retries = retries
        self._child: Optional[subprocess.Popen[str]] = None
        self._lock = threading.Lock()
        # A private server is reached directly; a proxy from the environment is for other addresses.
        self._opener = urllib.request.build_opener(_NoRedirect, *([] if url else [urllib.request.ProxyHandler({})]))

    # ---------------------------------------------------------------- documents

    def render(self, source: str, to: str = "pdf", *, files: Optional[Mapping[str, FileContent]] = None, **options: Any) -> Result:
        """Convert to pdf, html, docx, pptx, md or json. Options as in the REST API: format, brand,
        slides, theme, paper, margin, max_pages, toc, number_sections, title, bibliography,
        citation_style, strict."""
        return self._document("render", source, files, {"to": to, **options})

    def check(self, source: str, *, files: Optional[Mapping[str, FileContent]] = None, **options: Any) -> Result:
        """Validate without rendering."""
        return self._document("check", source, files, options)

    def repair(self, source: str, to: str = "pdf", *, files: Optional[Mapping[str, FileContent]] = None, **options: Any) -> Result:
        """Apply every safe fix and render when no errors are left; `.source` is the corrected document."""
        return self._document("repair", source, files, {"to": to, **options})

    def preview(self, source: str, pages: Optional[Sequence[int]] = None, dpi: int = 100, *, files: Optional[Mapping[str, FileContent]] = None, **options: Any) -> Result:
        """Pages or slides as PNG images, in `.images`; the first one unless `pages` says which."""
        return self._document("preview", source, files, {"pages": list(pages) if pages else None, "dpi": dpi, **options})

    def outline(self, source: str, *, files: Optional[Mapping[str, FileContent]] = None, **options: Any) -> Result:
        """Headings, figures, tables, equations and citations in order, in `.outline`."""
        return self._document("outline", source, files, options)

    def report(self, source: str, strictness: str = "standard", *, files: Optional[Mapping[str, FileContent]] = None, **options: Any) -> Result:
        """Draw the pages and judge them: `.ok` when they pass, and `.report` with the score and each finding.
        `strictness` is draft, standard or strict."""
        return self._document("report", source, files, {"strictness": strictness, **options})

    def template(self, kind: str) -> str:
        """The source of a starter document (memo, report, slides, ...)."""
        if not re.fullmatch(r"[a-z-]+", kind):
            raise ValueError(f"not a template name: {kind!r}")
        return str(self._request("GET", f"templates/{kind}")["source"])

    def health(self) -> Dict[str, Any]:
        return self._request("GET", "health")

    # ---------------------------------------------------------------- the private server

    def close(self) -> None:
        """Stop the private server, if one was started. A later call starts a new one."""
        with self._lock:
            child, self._child = self._child, None
            if child is None:
                return
            self._url = self._token = None
        atexit.unregister(self.close)
        child.terminate()
        try:
            child.wait(5)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()
        if child.stderr:
            child.stderr.close()

    def __enter__(self) -> "Texwright":
        return self

    def __exit__(self, *_: Any) -> None:
        self.close()

    def _argv(self) -> List[str]:
        if self._command:
            return self._command
        # On Windows this finds npm's texwright.cmd, which starts Node as a child of its own that
        # outlives it; the script beside it is run with Node directly instead.
        found = shutil.which("texwright")
        if found and found.lower().endswith((".cmd", ".bat", ".ps1")):
            script = Path(found).parent / "node_modules" / "texwright" / "dist" / "cli.mjs"
            node = shutil.which("node")
            if script.is_file() and node:
                return [node, str(script)]
        if not found:
            raise TexwrightError("The texwright command isn't installed (npm install -g texwright); or pass url= or command=", "not_installed")
        return [found]

    def _start(self) -> None:
        with self._lock:
            if self._url and (self._child is None or self._child.poll() is None):
                return
            token = secrets.token_urlsafe(32)
            env = {**os.environ, "TEXWRIGHT_TOKEN": token}
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            try:
                child = subprocess.Popen(
                    [*self._argv(), "serve", "--port", "0"],
                    stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                    env=env, text=True, encoding="utf-8", errors="replace", creationflags=flags,
                )
            except OSError as e:
                raise TexwrightError(f"Can't start texwright: {e}", "not_installed") from e
            assert child.stderr is not None
            said: List[str] = []
            ready = threading.Event()
            address: List[str] = []

            def listen() -> None:
                # Read to the end, so the child never blocks on a full pipe.
                for line in child.stderr:  # type: ignore[union-attr]
                    m = re.search(r"serves (http://127\.0\.0\.1:\d+)/v1", line)
                    if m and not address:
                        address.append(m.group(1))
                        ready.set()
                    elif len(said) < 20:
                        said.append(line.strip())
                ready.set()

            threading.Thread(target=listen, daemon=True).start()
            if not ready.wait(30) or not address:
                child.kill()
                child.wait()
                raise TexwrightError(f"texwright didn't start: {' '.join(said) or 'no answer in 30 s'}", "not_started")
            self._child, self._url, self._token = child, address[0], token
        atexit.register(self.close)

    # ---------------------------------------------------------------- requests

    def _document(self, op: str, source: str, files: Optional[Mapping[str, FileContent]], options: Mapping[str, Any]) -> Result:
        if options.get("compact"):
            raise TypeError("compact is for raw API calls; this module returns Diagnostic objects")
        body = {"source": source, "files": _files(files), **options}
        r = self._request("POST", op, {k: v for k, v in body.items() if v is not None})
        file = r.get("file") or {}
        return Result(
            ok=bool(r.get("ok")),
            diagnostics=[_diagnostic(d) for d in r.get("diagnostics", [])],
            data=base64.b64decode(file["base64"]) if file else None,
            mime=file.get("mime"),
            pages=r.get("page_count") or (r.get("stats") or {}).get("pages") or (r.get("pages") if isinstance(r.get("pages"), int) else None),
            placement=r.get("placement") or [],
            images=[Page(p["page"], p["width"], p["height"], base64.b64decode(p["png_base64"])) for p in r["pages"]] if op == "preview" else [],
            source=r.get("source"),
            fixed=[_fix(f) for f in r.get("fixed", [])],
            outline=r.get("outline"),
            report=r.get("report"),
        )

    def _request(self, method: str, path: str, body: Optional[Mapping[str, Any]] = None) -> Dict[str, Any]:
        if self._url is None or (self._child is not None and self._child.poll() is not None):
            self._start()
        url = self._url
        headers = {"Content-Type": "application/json"} if body is not None else {}
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        data = json.dumps(body).encode("utf-8") if body is not None else None
        attempt = 0
        while True:
            request = urllib.request.Request(f"{url}/v1/{path}", data=data, headers=headers, method=method)
            try:
                with self._opener.open(request, timeout=self._timeout) as res:
                    return json.loads(res.read())
            except urllib.error.HTTPError as e:
                with e:
                    raw = e.read()
                if e.code == 503 and attempt < self._retries:
                    attempt += 1
                    wait = e.headers.get("Retry-After", "1")
                    time.sleep(min(float(wait) if wait.isdigit() else 1.0, 10.0))
                    continue
                try:
                    problem = json.loads(raw)["error"]
                    message, code = str(problem["message"]), str(problem["code"])
                except (ValueError, KeyError, TypeError):
                    message, code = f"HTTP {e.code}", "http"
                raise TexwrightError(message, code, e.code) from None
            except ValueError as e:
                raise TexwrightError(f"{url} answered with something that is not JSON; is it a texwright server?", "not_texwright") from e
            except TimeoutError as e:
                raise TexwrightError(f"No answer from {url} in {self._timeout:g} s", "timeout") from e
            except OSError as e:
                if isinstance(getattr(e, "reason", None), TimeoutError):
                    raise TexwrightError(f"No answer from {url} in {self._timeout:g} s", "timeout") from e
                raise TexwrightError(f"Can't reach a texwright server at {url}: {getattr(e, 'reason', e)}", "unreachable") from e
