"""Reconstruct one simulated buy order without trusting its stored cash totals."""
from collections.abc import Iterable
from dataclasses import dataclass


@dataclass(frozen=True)
class Replay:
    status: str
    filled: int
    reserved: int
    spent: int
    # event, available delta, frozen delta, spent delta, all amounts in cents
    entries: list[tuple[str, int, int, int]]


def replay(quantity: int, limit: int, fills: Iterable[tuple[int, int]], cancelled: bool) -> Replay:
    """Rebuild entries in fill-id order. No writes, floating point or model calls."""
    if type(quantity) is not int or type(limit) is not int or quantity <= 0 or limit <= 0:
        raise ValueError("委托数量或限价无效")
    reserved = quantity * limit
    entries = [("RESERVE", -reserved, reserved, 0)]
    filled = spent = 0
    for size, price in fills:
        if type(size) is not int or not 0 < size <= quantity - filled:
            raise ValueError("成交数量超出委托范围")
        if type(price) is not int or not 0 < price <= limit:
            raise ValueError("成交价格超出限价范围")
        cost = size * price
        release = size * limit
        entries.append(("FILL", release - cost, -release, cost))
        filled += size
        spent += cost
        reserved -= release
    if cancelled:
        if not reserved:
            raise ValueError("已全部成交的订单不能撤单")
        entries.append(("CANCEL", reserved, -reserved, 0))
        reserved = 0
        status = "CANCELLED_PART" if filled else "CANCELLED_ALL"
    elif not filled:
        status = "SUBMITTED"
    else:
        status = "FILLED_ALL" if filled == quantity else "FILLED_PART"
    return Replay(status, filled, reserved, spent, entries)
