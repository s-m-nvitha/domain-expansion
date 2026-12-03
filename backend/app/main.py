"""FastAPI application entry point for DOMAIN EXPANSION."""

from __future__ import annotations

from contextlib import asynccontextmanager
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.routes import router, service
from app.config import settings
from app.services.seed_data import seed_demo_data


@asynccontextmanager
async def lifespan(_app: FastAPI):
    service.ensure_defaults()
    if not service.list_claims():
        seed_demo_data(service, reset_first=False)
    yield


app = FastAPI(
    title="DOMAIN EXPANSION",
    description="Conflict-aware · Context-aware · Time-aware AI Memory System",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(router)
