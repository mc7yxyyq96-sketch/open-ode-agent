"""Fictional prices for the local Fold framework demo, all amounts in fen."""

from fastapi import FastAPI, Query

app = FastAPI(title="折弯工坊 · 演示报价", version="1.0")


@app.get("/api/quote", summary="按件数计算一批支架的演示加工费")
def quote(count: int = Query(ge=1, le=500)) -> dict[str, int]:
    setup = 8000
    work = 950 * count
    return {"count": count, "setup": setup, "work": work, "total": setup + work}
