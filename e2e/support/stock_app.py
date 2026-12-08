from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from threading import Event

from fastapi import Request

from api.main import create_app
from api.movements import get_stock_clock
from db.config import Settings
from domain.auth import AuthService, AuthSettings


runtime = Path(__file__).resolve().parents[1] / '.tmp/stock'
settings = Settings()
app = create_app(settings)
lifespan = app.router.lifespan_context
race = Event()


@asynccontextmanager
async def fixture_lifespan(application):
    async with lifespan(application):
        application.state.auth_service = AuthService(
            settings.database_path, AuthSettings(),
            rate_clock=lambda: int((runtime / 'login-window').read_text()) * 3600,
        )
        yield


def fixture_clock(request: Request):
    participant = request.headers.get('X-E2E-Race')
    if participant == 'second':
        race.set()

    def clock():
        if participant == 'first':
            race.clear()
            (runtime / 'writer-ready').touch()
            if not race.wait(10):
                raise RuntimeError('The competing request did not arrive.')
        return datetime.fromisoformat((runtime / 'stock-clock').read_text())

    return clock


app.router.lifespan_context = fixture_lifespan
app.dependency_overrides[get_stock_clock] = fixture_clock
