import json
from contextlib import asynccontextmanager
from pathlib import Path

from api.main import create_app
from db.config import Settings
from domain.auth import AuthService, AuthSettings


e2e = Path(__file__).resolve().parents[1]
seed = json.loads((e2e / 'fixtures/feat-001-catalog_suppliers_and_access.seed.json').read_text())
settings_key = 'controlled-session-settings'
assert settings_key in seed['scenarios']['FAC-004']
auth_settings = AuthSettings(**seed['authSettings'][settings_key])
settings = Settings()
app = create_app(settings)
lifespan = app.router.lifespan_context
clock_path = e2e / '.tmp/catalog/clock.json'
clock_path.write_text(json.dumps({'epoch': 0, 'rate': 0}))


def clock_value(key):
    return json.loads(clock_path.read_text())[key]


@asynccontextmanager
async def controlled_lifespan(application):
    async with lifespan(application):
        application.state.auth_service = AuthService(
            settings.database_path, auth_settings,
            clock=lambda: clock_value('epoch'),
            rate_clock=lambda: clock_value('rate'),
        )
        yield


app.router.lifespan_context = controlled_lifespan
