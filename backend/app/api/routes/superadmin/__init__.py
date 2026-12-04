from ....services.rei_branches import fetch_rei_branches
from .common import external_router, router

# Register all sub-module routes onto `router` and `external_router`
from . import branches, customers_api, services, settings, tickets, users  # noqa: E402,F401

__all__ = ["router", "external_router", "fetch_rei_branches"]
