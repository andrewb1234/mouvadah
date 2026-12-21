"""SQLite can immediately recycle the highest deleted integer primary key."""

import pytest


def _tree(client, name):
    project = client.post("/api/v1/projects", json={"name": name}).json()
    return f"/api/v1/projects/{project['id']}/knowledge"


@pytest.mark.parametrize("other_project", [False, True])
def test_proposal_list_rejects_reused_node_identity(client, other_project):
    tree = _tree(client, "Original project")
    old = client.post(tree, json={"title": "Original"}).json()
    path = f"/api/v1/knowledge/{old['id']}"
    assert client.delete(path).status_code == 204
    if other_project:
        tree = _tree(client, "Another accessible project")
    new = client.post(tree, json={"title": "Replacement"}).json()
    assert new["id"] == old["id"]
    assert new["created_at"] != old["created_at"]
    url = f"{path}/proposals"
    proposal = client.post(url, json={"proposed_changes": {"title": "New"}}).json()
    identity = {"project_id": old["project_id"], "expected_created_at": old["created_at"]}
    assert client.get(url, params=identity).status_code == 404
    if other_project:
        assert client.get(url, params={"project_id": old["project_id"]}).status_code == 404
    current = {"project_id": new["project_id"], "expected_created_at": new["created_at"]}
    assert client.get(url, params=current).json() == [proposal]
    assert client.get(url).json() == [proposal]  # Legacy readers still work.


@pytest.mark.parametrize("source", ["outline", "context-trail"])
def test_child_and_checkpoint_reject_reused_parent(client, source):
    tree = _tree(client, "Project")
    original = client.post(tree, json={"title": "Original"}).json()
    if source == "outline":
        parent = client.get(tree, params={"outline": True}).json()[0]
    else:
        trail = client.get(f"{tree}/context-trail", params={"query": "Original"}).json()
        assert trail["load_order"][0]["created_at"] == original["created_at"]
        parent = trail["items"][0]
    assert parent["created_at"] == original["created_at"]
    assert parent["updated_at"] == original["updated_at"]
    assert client.delete(f"/api/v1/knowledge/{parent['id']}").status_code == 204
    new = client.post(tree, json={"title": "Replacement"}).json()
    assert new["id"] == original["id"]
    stale = {
        "parent_id": parent["id"],
        "expected_parent_updated_at": parent["updated_at"],
        "title": "Child or context checkpoint",
    }
    assert client.post(tree, json=stale).status_code == 409
    assert client.get(tree).json() == [new]
    current = {**stale, "expected_parent_updated_at": new["updated_at"]}
    # Equal revision tokens must not be enough to bind a different identity.
    reused = {**current, "expected_parent_created_at": original["created_at"]}
    assert client.post(tree, json=reused).status_code == 409
    current["expected_parent_created_at"] = new["created_at"]
    assert client.post(tree, json=current).status_code == 201
