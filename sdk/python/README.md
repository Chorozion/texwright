# texwright for Python

Documents, slides and Office files from Markdown, LaTeX or JSON.

```python
from pathlib import Path
from texwright import Texwright

with Texwright() as tw:
    r = tw.render(Path("report.md").read_text("utf-8"), to="docx", files={"chart.png": Path("chart.png")})
    if r.ok:
        r.save("report.docx")
    for d in r.diagnostics:
        print(d)
```

`Texwright()` starts the `texwright` command (Node 20 or newer) as a private server on this computer and stops it at the end of the `with` block. `Texwright(url=..., token=...)` uses a server that is already running.

`render`, `check`, `repair`, `preview` and `outline` take the document and the same options as the REST API. A problem in the document is a `Diagnostic` with a line, a hint and often a fix. A `TexwrightError` means that the server could not be reached, refused the request, or failed.

The module needs Python 3.9 and nothing else.
