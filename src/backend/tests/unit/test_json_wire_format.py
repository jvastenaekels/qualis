"""What the API's JSON looks like on the wire, whichever serialiser writes it.

An analysis can hold a NaN (a factor without a defining sort has no standard
error). Starlette's own encoder raises on it, which would be a 500; a typed
route goes through pydantic, which writes null.
"""

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.main import app as real_app


def test_nan_integer_keys_and_accents_on_the_wire() -> None:
    app = FastAPI(default_response_class=real_app.router.default_response_class)

    @app.get("/payload")
    def payload() -> dict[str, object]:
        return {"se": float("nan"), "placements": {1: 3, 2: -1}, "label": "Énoncé"}

    response = TestClient(app).get("/payload")

    assert response.status_code == 200
    assert response.content.decode() == (
        '{"se":null,"placements":{"1":3,"2":-1},"label":"Énoncé"}'
    )
