"""Project folder metadata models."""

from typing import Literal, Optional

from pydantic import Field

from .ai import AIProviderStatus
from .common import StrictModel


class ProjectInfo(StrictModel):
    # Folder name without the .seam suffix (legacy .sionnatwin projects keep loading).
    project_id: str
    name: str
    # Absolute path of the project folder on this machine.
    path: str
    scene_id: Optional[str] = None
    created_at: Optional[str] = None
    modified_at: Optional[str] = None


class ProjectCreateRequest(StrictModel):
    name: str = Field(min_length=1)
    # Derived from name when omitted (lowercased, non-alnum -> "_").
    project_id: Optional[str] = Field(default=None, pattern=r"^[a-z0-9_\-]+$")
    # "demo" generates the Sample Demo content (toy urban scene + TX/RX +
    # actors) programmatically — how a pip install gets its first project.
    # "starter" generates the Starter (1 TX · 1 RX): the Sample Demo's
    # geometry with tx_001, rx_001, car_001, the default config and every
    # mesh prim given an RF material (default project_id "starter").
    template: Literal["empty", "demo", "starter"] = "empty"


class HealthBackendStatus(StrictModel):
    name: str
    available: bool
    detail: str = ""


class HealthResponse(StrictModel):
    status: Literal["ok"] = "ok"
    app: str = "seam-studio"
    version: str
    schema_version: str
    sionna_available: bool
    backends: list[HealthBackendStatus] = Field(default_factory=list)
    ai_providers: list[AIProviderStatus] = Field(default_factory=list)
    project_roots: list[str] = Field(default_factory=list)
