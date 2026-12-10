"""Tests for 1:1 chat peer details, call decline delivery, outgoing vs missed direction, and call history deletion."""

from tests.test_notifications import until


def test_get_conversation_returns_peer_name_username_and_avatar(env) -> None:
    ta, a = env.guest("Alice")
    tb, b = env.guest("Krishna")
    env.client.patch("/v1/me", json={"username": "krishna_k", "avatar": "avatar-03"}, headers=env.auth(tb))
    cid = env.client.post("/v1/chat/direct", json={"user_id": b["id"]}, headers=env.auth(ta)).json()["conversation"]["id"]

    res_a = env.client.get(f"/v1/chat/conversations/{cid}", headers=env.auth(ta))
    assert res_a.status_code == 200
    conv_a = res_a.json()["conversation"]
    assert conv_a["name"] == "Krishna"
    assert conv_a["peer"]["display_name"] == "Krishna"
    assert conv_a["peer"]["username"] == "krishna_k"
    assert conv_a["peer"]["avatar"] == "avatar-03"

    res_b = env.client.get(f"/v1/chat/conversations/{cid}", headers=env.auth(tb))
    assert res_b.status_code == 200
    assert res_b.json()["conversation"]["name"] == "Alice"
    assert res_b.json()["conversation"]["peer"]["id"] == a["id"]


def test_decline_notifies_call_socket_and_status_endpoint(env) -> None:
    ta, _ = env.guest("Caller")
    tb, b = env.guest("Callee")
    env.client.post("/v1/contacts", json={"user_id": b["id"]}, headers=env.auth(tb))
    env.client.patch("/v1/me", json={"allow_calls": "everyone"}, headers=env.auth(tb))

    with env.client.websocket_connect("/v1/chat/ws", headers=env.auth(tb)) as app_b:
        call = env.client.post("/v1/calls/direct", json={"to": b["id"], "language": "en-IN"}, headers=env.auth(ta)).json()
        cid = call["call_id"]
        until(app_b, lambda m: m["type"] == "incoming_call" and m["call_id"] == cid)

        with env.client.websocket_connect(f"/v1/calls/{cid}/ws", headers=env.auth(ta)) as call_ws:
            call_ws.send_json({"type": "hello", "language": "en-IN"})
            until(call_ws, lambda m: m["type"] == "joined")

            r = env.client.post(f"/v1/calls/{cid}/decline", json={"reason": "declined"}, headers=env.auth(tb))
            assert r.status_code == 200

            ended = until(call_ws, lambda m: m["type"] == "call_ended")
            assert ended["outcome"] == "declined" and ended["peer_name"] == "Callee"

    st = env.client.get(f"/v1/calls/{cid}/status", headers=env.auth(ta)).json()
    assert st["outcome"] == "declined" and st["ringing"] is False


def test_cancel_is_outgoing_for_caller_and_missed_for_callee_and_history_deletes_per_user(env) -> None:
    ta, _ = env.guest("Caller")
    tb, b = env.guest("Krishna")
    env.client.patch("/v1/me", json={"allow_calls": "everyone"}, headers=env.auth(tb))

    with env.client.websocket_connect("/v1/chat/ws", headers=env.auth(tb)):
        c1 = env.client.post("/v1/calls/direct", json={"to": b["id"], "language": "en-IN"}, headers=env.auth(ta)).json()
        env.client.post(f"/v1/calls/{c1['call_id']}/cancel", headers=env.auth(ta))

    with env.client.websocket_connect("/v1/chat/ws", headers=env.auth(tb)):
        c2 = env.client.post("/v1/calls/direct", json={"to": b["id"], "language": "en-IN"}, headers=env.auth(ta)).json()
        env.client.post(f"/v1/calls/{c2['call_id']}/cancel", headers=env.auth(ta))

    caller_hist = env.client.get("/v1/calls/history", headers=env.auth(ta)).json()["calls"]
    callee_hist = env.client.get("/v1/calls/history", headers=env.auth(tb)).json()["calls"]
    assert len(caller_hist) == 2 and all(h["direction"] == "outgoing" and h["status"] != "missed" for h in caller_hist)
    assert len(callee_hist) == 2 and all(h["direction"] == "incoming" and h["status"] == "missed" for h in callee_hist)

    # Deleting one call hides it only for the caller
    r = env.client.delete(f"/v1/calls/history/{c1['call_id']}", headers=env.auth(ta))
    assert r.status_code == 200
    assert [h["call_id"] for h in env.client.get("/v1/calls/history", headers=env.auth(ta)).json()["calls"]] == [c2["call_id"]]
    assert len(env.client.get("/v1/calls/history", headers=env.auth(tb)).json()["calls"]) == 2

    # Clearing all history clears only the caller's list
    r2 = env.client.delete("/v1/calls/history", headers=env.auth(ta))
    assert r2.status_code == 200
    assert env.client.get("/v1/calls/history", headers=env.auth(ta)).json()["calls"] == []
    assert len(env.client.get("/v1/calls/history", headers=env.auth(tb)).json()["calls"]) == 2
