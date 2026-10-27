"""What a browser frontend relies on, regardless of which endpoint it calls.

A browser enforces CORS on every response, errors included. A response
without Access-Control-Allow-Origin is not shown to the page as an error;
it is hidden behind a generic CORS failure, and the page cannot read the
status, the problem code or the request id. So these properties are checked
on each KIND of failure, not just on success.
"""

from __future__ import annotations

import pytest
from fastapi.routing import APIRoute

from app.config import get_settings
from app.main import app

PROBLEM = "application/problem+json"


@pytest.fixture
def origin() -> str:
    return get_settings().cors_origin_list[0]


@pytest.fixture
def failing_route():
    """A route that raises something the application does not handle."""

    async def explode() -> None:
        raise RuntimeError("deliberate failure for the test")

    route = APIRoute("/__test/explode", explode, methods=["GET"])
    app.router.routes.append(route)
    yield route.path
    app.router.routes.remove(route)


def assert_browser_can_read(response, origin: str) -> None:
    assert response.headers.get("access-control-allow-origin") == origin
    assert response.headers.get("access-control-allow-credentials") == "true"
    assert response.headers.get("x-request-id")
    assert "x-request-id" in response.headers.get("access-control-expose-headers", "")


@pytest.mark.asyncio
class TestCors:
    async def test_preflight_allows_the_frontend_with_credentials(self, client, origin):
        response = await client.options(
            "/api/v1/auth/login",
            headers={
                "Origin": origin,
                "Access-Control-Request-Method": "POST",
                "Access-Control-Request-Headers": "content-type,authorization",
            },
        )

        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin
        assert response.headers["access-control-allow-credentials"] == "true"
        allowed = response.headers["access-control-allow-headers"].lower()
        assert "authorization" in allowed and "content-type" in allowed

    async def test_an_origin_not_on_the_list_gets_no_cors_headers(self, client):
        response = await client.get("/api/v1/me", headers={"Origin": "http://evil.example"})

        assert "access-control-allow-origin" not in response.headers


@pytest.mark.asyncio
class TestEveryErrorReachesTheBrowser:
    async def test_not_signed_in(self, client, origin):
        response = await client.get("/api/v1/me", headers={"Origin": origin})

        assert response.status_code == 401
        assert response.headers["content-type"] == PROBLEM
        assert_browser_can_read(response, origin)

    async def test_invalid_body(self, client, origin):
        response = await client.post("/api/v1/auth/login", json={}, headers={"Origin": origin})

        assert response.status_code == 400
        assert response.json()["code"] == "VALIDATION_FAILED"
        assert_browser_can_read(response, origin)

    async def test_unknown_address_uses_the_problem_envelope(self, client, origin):
        response = await client.get("/api/v1/no-such-thing", headers={"Origin": origin})

        assert response.status_code == 404
        assert response.headers["content-type"] == PROBLEM
        assert response.json()["code"] == "NOT_FOUND"
        assert_browser_can_read(response, origin)

    async def test_wrong_method_uses_the_problem_envelope(self, client, origin):
        response = await client.delete("/api/v1/auth/login", headers={"Origin": origin})

        assert response.status_code == 405
        assert response.headers["content-type"] == PROBLEM
        assert "POST" in response.headers["allow"]
        assert_browser_can_read(response, origin)

    async def test_an_unhandled_failure_still_carries_cors_headers(
        self, client, origin, failing_route
    ):
        # Before the fix this response had no Access-Control-Allow-Origin and
        # no x-request-id: the handler ran outside the CORS middleware.
        response = await client.get(failing_route, headers={"Origin": origin})

        assert response.status_code == 500
        assert response.headers["content-type"] == PROBLEM
        assert_browser_can_read(response, origin)

    async def test_an_unhandled_failure_reveals_nothing_internal(
        self, client, origin, failing_route
    ):
        response = await client.get(failing_route, headers={"Origin": origin})
        body = response.json()

        assert body["code"] == "INTERNAL_ERROR"
        assert "deliberate" not in response.text
        assert "RuntimeError" not in response.text
        # The id in the body is the one in the header, so a screenshot of the
        # error is enough to find the log line.
        assert body["requestId"] == response.headers["x-request-id"]

    async def test_a_caller_supplied_request_id_is_kept(self, client, origin):
        response = await client.get(
            "/api/v1/me", headers={"Origin": origin, "X-Request-Id": "trace-from-the-frontend"}
        )

        assert response.headers["x-request-id"] == "trace-from-the-frontend"
        assert response.json()["requestId"] == "trace-from-the-frontend"


class TestOpenApiDescribesEveryResponse:
    """A frontend generates its types from /openapi.json.

    An endpoint whose success response is an untyped object becomes ``any``
    in the generated client, and every field the page reads from it is then
    unchecked. So each route must declare a model (or answer 204, or
    redirect: neither has a body to type).
    """

    def test_every_success_response_names_a_schema(self):
        spec = app.openapi()
        untyped = []
        for path, operations in spec["paths"].items():
            for method, operation in operations.items():
                code, response = next(
                    (c, r) for c, r in operation["responses"].items() if c[0] in "23"
                )
                if code == "204" or code.startswith("3"):
                    continue
                schema = response.get("content", {}).get("application/json", {}).get("schema", {})
                # Sign-in answers with one of two shapes; a union of named
                # schemas names them just as well.
                union = schema.get("anyOf", [])
                if "$ref" not in schema and not (union and all("$ref" in s for s in union)):
                    untyped.append(f"{method.upper()} {path}")

        assert untyped == []

    def test_responses_use_camel_case_names(self):
        schemas = app.openapi()["components"]["schemas"]

        student = schemas["StudentDetailOut"]["properties"]
        assert "admissionNumber" in student
        assert "admission_number" not in student
