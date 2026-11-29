"""Regression: turn-summary queries must stay backed by the composite index.

The concise chat timeline loads turn summaries page by page. Every query in that
path filters ``message.turn_id`` (often together with ``message_type`` and an
``ORDER BY sequence_number``). Without an index those queries scan the whole
message table, which makes the API slower as the workspace accumulates history.

This module only asserts the index name / query plan — never absolute timings —
so it is deterministic on CI.
"""

import sqlite3
from pathlib import Path

from sqlmodel import SQLModel, create_engine

import broca.session.models as _models  # noqa: F401  (register all tables in metadata)
from broca.session.models import Message

INDEX_NAME = "ix_message_turn_id_type_seq"
INDEX_COLUMNS = ["turn_id", "message_type", "sequence_number"]


def test_message_model_declares_composite_index() -> None:
    """The ORM metadata used for fresh databases must declare the index."""
    indexes = {index.name: index for index in Message.__table__.indexes}
    assert INDEX_NAME in indexes
    assert [column.name for column in indexes[INDEX_NAME].columns] == INDEX_COLUMNS


def test_turn_summary_query_uses_index(tmp_path: Path) -> None:
    """A fresh DB created from metadata must use the index for the hot query."""
    db_path = tmp_path / "turn_index.db"
    engine = create_engine(f"sqlite:///{db_path}")
    SQLModel.metadata.create_all(engine)
    engine.dispose()

    sql = (
        "EXPLAIN QUERY PLAN SELECT message_id FROM message "
        "WHERE turn_id = ? AND message_type IN ('STEP_START', 'TOOL_CALL') "
        "ORDER BY sequence_number"
    )
    with sqlite3.connect(db_path) as conn:
        index_names = {row[1] for row in conn.execute("PRAGMA index_list(message)")}
        plan_rows = conn.execute(sql, ("t-1",)).fetchall()
        plan = " | ".join(str(row[3]) for row in plan_rows)

    assert INDEX_NAME in index_names
    assert INDEX_NAME in plan, f"query plan did not use the composite index: {plan}"
