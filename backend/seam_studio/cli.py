"""``seam-studio`` console entry point.

Launches the FastAPI backend (which also serves the bundled frontend in a
pip install) and opens the browser. On the default project folder
(``~/.seam/projects`` when installed; in a source checkout the repo's
``projects/``, into which the committed examples are copied) the first run
creates the Sample Demo, and every start creates the Starter (1 TX, 1 RX)
when it is missing; a new browser opens the Starter first. A folder named
with ``--project-root`` or SEAM_PROJECT_ROOTS never receives the Starter.

    seam-studio                     # start on 127.0.0.1:8000 + open browser
    seam-studio --port 9000
    seam-studio --project-root D:\\twins   # equivalent to SEAM_PROJECT_ROOTS
    seam-studio --no-browser
"""

from __future__ import annotations

import argparse
import os
import threading
import webbrowser


def _bootstrap_demo() -> None:
    """Create the Sample Demo project when no project exists anywhere.

    Import happens here (after --project-root landed in the environment) so
    the settings cache resolves the roots the user asked for. Never fatal:
    a bootstrap failure still leaves a working (empty) app.
    """
    from seam_studio.api.deps import get_store
    from seam_studio.services.demo_project import create_demo_project

    store = get_store()
    try:
        if not store.list_projects():
            project_dir = create_demo_project(store)
            print(f"first run: created Sample Demo project at {project_dir}")
    except Exception as exc:  # noqa: BLE001 - never block startup on the demo
        print(f"warning: demo project bootstrap failed: {exc}")


def _explicit_roots(project_root: str | None) -> bool:
    """True when the user named the project roots (--project-root, or the
    SEAM_PROJECT_ROOTS / legacy SIONNATWIN_PROJECT_ROOTS environment).
    Must be evaluated before --project-root is written into the environment."""
    return bool(project_root) or bool(
        os.environ.get("SEAM_PROJECT_ROOTS") or os.environ.get("SIONNATWIN_PROJECT_ROOTS")
    )


def _bootstrap_starter(store, explicit_roots: bool) -> None:
    """Create the Starter (1 TX, 1 RX) project in the store's first root when
    it is missing, only on a default project root (never under an explicit
    --project-root / SEAM_PROJECT_ROOTS: curated research roots stay as they
    are). Never fatal: seed_starter_project logs its own error and returns
    False, so a False with no Starter afterwards is reported here."""
    from seam_studio.services.demo_project import (
        STARTER_ID,
        seed_starter_project,
        starter_seeding_allowed,
    )
    from seam_studio.services.project_store import ProjectNotFoundError

    if not starter_seeding_allowed(explicit_roots):
        return
    # ASCII only (legacy-codepage consoles): no middle dot in these lines.
    if seed_starter_project(store):
        print(f"created the Starter project in {store.roots[0]}")
        return
    try:
        store.resolve(STARTER_ID)
    except (ProjectNotFoundError, OSError):
        # OSError: the root cannot be listed either; still not fatal.
        root = store.roots[0] if store.roots else "the project root"
        print(f"warning: could not create the Starter project in {root} (details in the log)")


def main() -> None:
    # ASCII only: argparse writes help straight to stdout, and on Windows a
    # legacy-codepage console (e.g. Korean cp949) raises UnicodeEncodeError on
    # characters like an em dash, crashing `seam-studio --help`.
    parser = argparse.ArgumentParser(
        prog="seam-studio",
        description=(
            "SEAM Studio - unified RF-visual scene authoring, validation and "
            "Sionna RT simulation workbench."
        ),
    )
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8000, help="port (default: 8000)")
    parser.add_argument(
        "--project-root",
        default=None,
        help="projects directory (default: ~/.seam/projects when installed; "
        "the repo's projects/ in a source checkout). Equivalent to the "
        "SEAM_PROJECT_ROOTS environment variable.",
    )
    parser.add_argument(
        "--no-browser", action="store_true", help="do not open the browser on start"
    )
    args = parser.parse_args()
    # Before the line below turns --project-root into SEAM_PROJECT_ROOTS.
    explicit_roots = _explicit_roots(args.project_root)

    # Must land in the environment BEFORE seam_studio.core.config's lru_cached
    # get_settings() is first evaluated (hence the local imports below).
    if args.project_root:
        os.environ["SEAM_PROJECT_ROOTS"] = args.project_root

    import uvicorn

    from seam_studio.api.deps import get_store
    from seam_studio.core.config import get_settings
    from seam_studio.main import app
    from seam_studio.services.demo_project import seed_default_checkout_projects

    # Ensure the primary root exists so first project creation never 500s.
    roots = get_settings().project_roots
    if roots:
        roots[0].mkdir(parents=True, exist_ok=True)
    seed_default_checkout_projects()
    _bootstrap_demo()
    _bootstrap_starter(get_store(), explicit_roots)

    url = f"http://{args.host}:{args.port}"
    print(f"SEAM Studio on {url}  (projects: {', '.join(str(r) for r in roots)})")
    if not args.no_browser:
        # Open after a short delay so the first paint hits a live server.
        threading.Timer(1.2, webbrowser.open, args=(url,)).start()

    uvicorn.run(app, host=args.host, port=args.port, log_level="info")


if __name__ == "__main__":
    main()
