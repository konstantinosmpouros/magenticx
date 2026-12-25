from __future__ import annotations


async def test_get_user_preferences_defaults_when_no_row_exists(client, seeded_user):
    response = await client.get(f"/v1/preferences/{seeded_user.id}")

    assert response.status_code == 200
    assert response.json() == {
        "suggestionsEnabled": True,
        "showMessageTokenUsage": False,
        "searchPastConvs": False,
        "useMemory": True,
        "personality": "default",
        "customInstructions": {
            "enabled": False,
            "nickname": "",
            "occupation": "",
            "traits": "",
            "about": "",
        },
        "voiceModeVoice": "alloy",
        "uiLanguage": None,
    }


async def test_put_user_preferences_normalizes_an_unsupported_voice(client, seeded_user):
    """An unknown voice fails closed to the default (voice mode has no language
    preference: its languages are inferred per session), and the saved
    document round-trips. Tool enablement is deliberately absent: it is no longer
    a preference (see migration 0016) — it lives per (user, agent) on the agents
    service, so a preferences PUT can neither enable nor disable a tool.
    `prefersAgenticChat` is absent for the same reason (see migration 0018):
    it was stored and returned but never consumed, so it was retired."""
    response = await client.put(
        f"/v1/preferences/{seeded_user.id}",
        json={
            "suggestionsEnabled": False,
            "voiceModeVoice": "unsupported-realtime-voice",
        },
    )

    assert response.status_code == 200
    assert response.json() == {
        "suggestionsEnabled": False,
        "showMessageTokenUsage": False,
        "searchPastConvs": False,
        "useMemory": True,
        "personality": "default",
        "customInstructions": {
            "enabled": False,
            "nickname": "",
            "occupation": "",
            "traits": "",
            "about": "",
        },
        "voiceModeVoice": "alloy",
        "uiLanguage": None,
    }

    follow_up = await client.get(f"/v1/preferences/{seeded_user.id}")
    assert follow_up.status_code == 200
    assert follow_up.json() == response.json()


async def test_a_field_we_no_longer_have_is_ignored(client, seeded_user):
    """The app on a phone can be older than the bridge: it still sends the
    retired ``improveModel`` (migration 0091). Its save must go through, and the
    field must not come back."""
    response = await client.put(
        f"/v1/preferences/{seeded_user.id}", json={"improveModel": True, "useMemory": False}
    )

    assert response.status_code == 200
    assert response.json()["useMemory"] is False
    assert "improveModel" not in response.json()
