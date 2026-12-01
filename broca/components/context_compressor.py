"""ContextCompressor component interface.

Unified token monitoring + memory extraction + truncation compression.
The default implementation is ``broca.context_compressor.DefaultContextCompressor``:
a generic executor that delegates compression logic to pluggable strategies
(``session_memory`` / ``sliding_window``) and shares the post-compression
context rebuild.
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from typing import TYPE_CHECKING

from broca.components.base import BaseComponent

if TYPE_CHECKING:
    from broca.context import Context
    from broca.context_compressor import CompressionStats


class ContextCompressor(BaseComponent, ABC):
    """Context compressor interface — token gating + pluggable compression.

    The concrete executor owns strategy-specific details (memory file paths,
    extraction state); this ABC exposes only the strategy-neutral operations
    the rest of the system depends on.
    """

    # ------------------------------------------------------------------
    # Compression operations
    # ------------------------------------------------------------------

    @abstractmethod
    async def check_and_compress(
        self,
        context: "Context",
        force: bool = False,
    ) -> CompressionStats:
        """Check token threshold and trigger compression.

        When ``force=True`` (e.g. ``/compact`` command), the threshold check
        is skipped and compression runs immediately.

        Runtime dependencies are injected once via ``initialize()``; the
        compressor reads provider / model / last_context_length / config live
        from those injected references.

        Args:
            context: The ``Context`` instance to check/compress.
            force: If True, skip threshold check (forced compression).

        Returns:
            ``CompressionStats`` with truncation statistics.
        """
        ...

    @abstractmethod
    def estimate_context_tokens(self, context: "Context") -> int:
        """Estimate the token count of the current context.

        Used when no real token count is available from an LLM round-trip —
        most notably by ``/compact``, which rewrites
        ``Agent.last_context_length`` with the post-compression estimate so
        the sidebar counter reflects the new context size.

        Args:
            context: The ``Context`` instance to measure.

        Returns:
            Estimated token count (heuristic, not provider-exact).
        """
        ...

    @abstractmethod
    def clear_compression_state(self) -> None:
        """Clear the compressor's persisted state for the current agent.

        Concrete implementations may delete memory files, reset internal flags
        and restore defaults.  Used by ``clear_*`` commands.
        """
        ...
