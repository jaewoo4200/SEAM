"""The issue-code list in ``schemas/validation.py`` names every code that has
suggested actions in the validator, so the documented list stays complete."""

from seam_studio.schemas import validation
from seam_studio.services.scene_validator import _SUGGESTED_ACTIONS


def test_every_suggested_action_code_is_documented():
    doc = validation.__doc__ or ""
    missing = [code for code in _SUGGESTED_ACTIONS if f"- {code} " not in doc]
    assert missing == []
