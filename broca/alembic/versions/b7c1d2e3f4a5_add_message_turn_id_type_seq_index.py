"""add message turn_id/message_type/sequence_number composite index

为简洁模式 turn 摘要提供按 turn 的索引扫描路径：
`WHERE turn_id = ? AND message_type IN (...) ORDER BY sequence_number`
此前 message.turn_id 无索引，所有按 turn 的过滤/聚合均为全表扫描。

Revision ID: b7c1d2e3f4a5
Revises: 0a1b2c3d4e5f
Create Date: 2026-11-26

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = "b7c1d2e3f4a5"
down_revision: Union[str, Sequence[str], None] = "0a1b2c3d4e5f"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

INDEX_NAME = "ix_message_turn_id_type_seq"
INDEX_COLUMNS = ["turn_id", "message_type", "sequence_number"]


def upgrade() -> None:
    """Upgrade schema: 创建复合索引（与 SQLModel metadata 声明保持一致）。"""
    with op.batch_alter_table("message", schema=None) as batch_op:
        batch_op.create_index(batch_op.f(INDEX_NAME), INDEX_COLUMNS, unique=False)


def downgrade() -> None:
    """Downgrade schema: 移除复合索引。"""
    with op.batch_alter_table("message", schema=None) as batch_op:
        batch_op.drop_index(batch_op.f(INDEX_NAME))
