"""Apply versioned database migrations inside a SQLite write transaction."""

from argparse import ArgumentParser
from pathlib import Path

from alembic import command
from alembic.config import Config
from sqlalchemy import create_engine
from sqlalchemy.pool import NullPool

from db.config import Settings
from db.connection import connect


def migrate(
    database: Path, revision: str = "head", *, downgrade: bool = False,
) -> None:
    """Upgrade a file by default, or roll back to a revision or step."""
    database.parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(
        "sqlite://",
        creator=lambda: connect(database),
        poolclass=NullPool,
    )
    scripts = Path(__file__).with_name("migrations")
    try:
        with engine.begin() as connection:
            connection.exec_driver_sql("BEGIN IMMEDIATE")
            config = Config(attributes={"connection": connection})
            config.set_main_option(
                "script_location", str(scripts).replace("%", "%%"),
            )
            if downgrade or revision == "base":
                command.downgrade(config, revision)
            else:
                command.upgrade(config, revision)
    finally:
        engine.dispose()


def main() -> None:
    """Run the migration against the active environment database."""
    parser = ArgumentParser(description=__doc__)
    parser.add_argument(
        "--downgrade", action="store_true",
        help="Roll back to the given revision or relative step (e.g. -1).",
    )
    parser.add_argument("revision", nargs="?", help="Target (default: head).")
    arguments = parser.parse_args()
    if arguments.downgrade and arguments.revision is None:
        parser.error("--downgrade requires a target revision or step")
    migrate(
        Settings().database_path,
        arguments.revision or "head",
        downgrade=arguments.downgrade,
    )


if __name__ == "__main__":
    main()
