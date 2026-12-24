"""The settings, with the cases of the TypeScript's test/settings.test.ts."""

import pytest

from drexpactor.chat import limits, reason


@pytest.mark.parametrize(
    ("raw", "window", "at", "by"),
    [
        (None, 1_000_000, 180_000, "DREXPACTOR_AT=180000, the default"),
        ("300000", 1_000_000, 300_000, "DREXPACTOR_AT=300000"),
        ("2000", 200_000, 2000, "DREXPACTOR_AT=2000"),
        ("0", 1_000_000, 0, "DREXPACTOR_AT=0"),
        ("40%", 1_000_000, 400_000, "DREXPACTOR_AT=40%"),
        ("40%", 200_000, 180_000, "DREXPACTOR_AT=40%, minimum 180000"),
        ("0%", 1_000_000, 0, "DREXPACTOR_AT=0%"),
    ],
)
def test_at_is_a_token_count_or_a_percentage_never_under_the_default(raw, window, at, by):
    got = limits(raw, None, window)
    assert (got.at, got.by, got.wrong) == (at, by, [])
    assert got.budget == 0.35 * min(window, at or window)


@pytest.mark.parametrize("raw", ["300k", "-1", "150%", "half", "0.4"])
def test_an_unusable_at_is_said_to_be_and_the_default_is_used(raw):
    got = limits(raw, None, 1_000_000)
    assert got.at == 180_000
    assert got.wrong == [
        f'DREXPACTOR_AT="{raw}" is not valid, so the default 180000 is used. '
        "Use a token count like 300000 or a percentage like 40%."
    ]


def test_an_unusable_keep_is_said_to_be_and_the_default_is_used():
    got = limits(None, "35%", 200_000)
    assert got.budget == 0.35 * 180_000
    assert got.wrong == [
        'DREXPACTOR_KEEP="35%" is not valid, so the default 0.35 is used. Use a share from 0 to 1, like 0.35.'
    ]


def test_the_reason():
    line = "Compacted at 402K tokens, 40% of the 1M window (DREXPACTOR_AT=40%)"
    assert reason(402_300, 1_000_000, "DREXPACTOR_AT=40%") == line
