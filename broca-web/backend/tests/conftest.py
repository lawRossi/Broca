"""Make the tests exercise the workspace source, not the stale installed copy.

`poetry install` copies `app/` into site-packages (`packages = [{include = "app"}]`,
non-editable), and pytest puts the *test* directory on `sys.path` — so
`from app.main import ...` used to resolve to `site-packages/app`, i.e. the code as
of the last `poetry install`. Tests then asserted against a snapshot and silently
went green while the workspace source had moved on. Pin the workspace root first.
"""

import sys
from pathlib import Path

_BACKEND_ROOT = str(Path(__file__).resolve().parents[1])
if sys.path and sys.path[0] != _BACKEND_ROOT:
    sys.path.insert(0, _BACKEND_ROOT)
