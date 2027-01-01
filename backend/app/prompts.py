"""Prompt for 'face -> full body', shared by the free and the paid providers.

The pose comes from the user's own description. Image models follow an explicit pose sentence much
better than a pose buried in a list of clothes, so the detected pose is also stated on its own
("The person is sitting down (seated), not standing."). Without any pose word the person stands.
"""

from __future__ import annotations

import re

# (name, pattern, sentence). The first match wins, so more specific poses come first.
_POSES: list[tuple[str, str, str]] = [
    (
        "sitting on the ground",
        r"\bcross[- ]?legged\b|\b(sit|sits|sitting|seated|baith\w*)\b[^.]*\b(floor|ground|grass|sand|carpet|rug|mat|zameen)\b",
        "The person is sitting on the ground, not standing.",
    ),
    (
        "sitting",
        r"\b(sit|sits|sitting|seated|perched|baith|baitha|baithi|baithe|baithay)\b",
        "The person is sitting down (seated), not standing.",
    ),
    ("kneeling", r"\b(kneel|kneels|kneeling|knelt)\b|\bon (his|her|their|one|both) knees?\b", "The person is kneeling, not standing."),
    ("crouching", r"\b(crouch|crouches|crouching|squat|squats|squatting)\b", "The person is crouching, not standing."),
    ("lying down", r"\b(lying|laying|reclining|lies down|lie down)\b", "The person is lying down, not standing."),
    ("walking", r"\b(walk|walks|walking|stroll|strolling)\b", "The person is walking."),
    ("running", r"\b(run|runs|running|jog|jogging|sprint\w*)\b", "The person is running."),
    ("dancing", r"\b(dance|dances|dancing)\b", "The person is dancing."),
    ("jumping", r"\b(jump|jumps|jumping)\b", "The person is jumping."),
]

_STANDING = ("standing", "The person is standing upright.")
_SEATS = r"\b(chair|bench|stool|sofa|couch|seat|steps|stairs|wall|rock|stone|car|bike|motorbike|swing|bed|table|desk)\b"


def detect_pose(description: str) -> tuple[str, str]:
    """(pose name, pose sentence) for a free-text description; standing when none is given."""
    text = description.lower()
    if re.search(r"\b(standing|stands|stand|khara|khari|kharay|khare)\b", text) and not re.search(_POSES[1][1], text):
        return _STANDING
    for name, pattern, sentence in _POSES:
        if re.search(pattern, text):
            return name, sentence
    return _STANDING


def person_prompt(description: str, lighting: str, reference: str = "this photo") -> str:
    """Instruction for an image-editing model that turns a face photo into a full-body photo."""
    desc = description.strip().rstrip(".") or "wearing smart casual clothes"
    pose, sentence = detect_pose(desc)
    seat = ""
    if pose.startswith("sitting"):
        seat = " Keep the person and whatever they sit on completely inside the frame, with empty space on both sides."
        if pose == "sitting" and not re.search(_SEATS, desc.lower()):
            seat = " Show what the person sits on." + seat
    return (
        f"Create a realistic full-body photograph of the exact same person as in {reference}, with the whole body "
        f"in the frame from the top of the head down to the feet. {sentence}{seat} "
        f"Pose and clothes as described: {desc}. "
        "Keep the face, identity, facial features, hairstyle, skin tone and age exactly the same. "
        "Natural body proportions, centered, eye-level camera, 50mm lens, sharp focus. "
        f"Plain light grey seamless studio background. {lighting.strip().rstrip('.') or 'Soft, even lighting'}."
    )
