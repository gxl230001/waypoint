import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routers.imu import router as imu_router
from routers.vision import router as vision_router
from routers.voice import router as voice_router
from fall import router as fall_router
from vision.config import VisionConfig
from vision.engine import VisionEngine

logger = logging.getLogger("uvicorn.error")


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Load the obstacle detection model once, before serving requests.
    app.state.vision = None
    app.state.vision_error = None
    config = VisionConfig.from_env()
    if not config.enabled:
        app.state.vision_error = "Vision is disabled (WAYPOINT_VISION_ENABLED=0)."
    else:
        try:
            app.state.vision = VisionEngine.load(config)
        except Exception as error:  # keep the rest of the API usable
            app.state.vision_error = str(error)
            logger.error("[vision] not available: %s", error)
    yield
    if app.state.vision is not None:
        app.state.vision.shutdown()


app = FastAPI(
    title="Waypoint API",
    description="Backend for the low-vision navigation MVP.",
    version="0.1.0",
    lifespan=lifespan,
)

# Development configuration only.
# Restrict origins before deploying publicly.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(imu_router)
app.include_router(fall_router)
app.include_router(voice_router)
app.include_router(vision_router)



@app.get("/")
def root():
    return {
        "name": "Waypoint API",
        "status": "running",
        "version": "0.1.0",
    }


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/api/v1/navigation/status")
def navigation_status():
    return {
        "navigation_available": False,
        "message": "Navigation engine not implemented yet.",
    }