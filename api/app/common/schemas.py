"""Response helpers shared by every module."""

from __future__ import annotations

from decimal import Decimal
from typing import Annotated, Generic, TypeVar

from pydantic import BaseModel, ConfigDict, PlainSerializer

T = TypeVar("T")

#: A database NUMERIC, sent as a JSON number.
#:
#: Pydantic writes ``Decimal`` as a string ("30.00") so that no precision is
#: lost in transit. These values are scores, weights and credit hours with at
#: most two decimal places, which a JSON number carries exactly — and a
#: frontend that has to ``parseFloat`` every score is a frontend that will one
#: day add "30.00" + "45.50" and get "30.0045.50". Arithmetic stays in
#: ``Decimal`` on this side; only the wire format changes.
Number = Annotated[
    Decimal, PlainSerializer(lambda value: float(value), return_type=float, when_used="json")
]


class CamelModel(BaseModel):
    """Serialises camelCase on the way out, so clients see one convention.

    The Node application returned camelCase and the clients were written
    against it; changing the wire format mid-port would break them for no
    benefit.
    """

    model_config = ConfigDict(populate_by_name=True, from_attributes=True)


class DataList(BaseModel, Generic[T]):
    """Every list endpoint answers ``{"data": [...]}``."""

    data: list[T]
