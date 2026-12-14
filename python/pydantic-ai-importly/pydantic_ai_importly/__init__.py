"""Importly tools for Pydantic AI agents: files, transcripts and metadata from video and audio links."""

from importlib import metadata

from pydantic_ai_importly.toolset import ImportlyToolset

try:
    __version__ = metadata.version(__package__ or "pydantic_ai_importly")
except metadata.PackageNotFoundError:
    __version__ = ""

__all__ = ["ImportlyToolset", "__version__"]
