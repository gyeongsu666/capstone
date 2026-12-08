from logging.config import fileConfig

from alembic import context
from sqlalchemy import engine_from_config, pool

from app.config import get_settings
from app.models import Base

config = context.config
if config.config_file_name is not None:
    fileConfig(config.config_file_name)
config.set_main_option("sqlalchemy.url", get_settings().database_url.replace("%", "%%"))
target_metadata = Base.metadata

# PostGIS 확장이 public 스키마에 두는 시스템 테이블·뷰는 autogenerate 비교 대상에서 제외한다.
POSTGIS_TABLES = {
    "spatial_ref_sys",
    "geometry_columns",
    "geography_columns",
    "raster_columns",
    "raster_overviews",
}


def include_object(object_, name, type_, reflected, compare_to) -> bool:
    if type_ == "table" and name in POSTGIS_TABLES:
        return False
    table = getattr(object_, "table", None)
    if table is not None and table.name in POSTGIS_TABLES:
        return False
    return True


def compare_type(context_, inspected_column, metadata_column, inspected_type, metadata_type):
    """REAL과 Float(24)는 PostgreSQL에서 같은 타입(float4)이므로 차이로 보지 않는다."""
    from sqlalchemy import Float
    from sqlalchemy.dialects.postgresql import REAL

    if isinstance(inspected_type, REAL) and isinstance(metadata_type, Float) and metadata_type.precision == 24:
        return False
    return None  # 나머지는 Alembic 기본 비교


def run_migrations_offline() -> None:
    """DB 없이 SQL만 출력(alembic upgrade head --sql)."""
    context.configure(
        url=config.get_main_option("sqlalchemy.url"),
        target_metadata=target_metadata,
        literal_binds=True,
        include_object=include_object,
        compare_type=compare_type,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    connectable = engine_from_config(config.get_section(config.config_ini_section, {}), prefix="sqlalchemy.", poolclass=pool.NullPool)
    with connectable.connect() as connection:
        context.configure(
            connection=connection,
            target_metadata=target_metadata,
            include_object=include_object,
            compare_type=compare_type,
        )
        with context.begin_transaction():
            context.run_migrations()


if context.is_offline_mode():
    run_migrations_offline()
else:
    run_migrations_online()
