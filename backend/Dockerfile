FROM python:3.13-slim-bookworm
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends age openssh-client \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 10001 inventory \
    && useradd --uid 10001 --gid 10001 --no-create-home inventory \
    && install -d -m 0700 -o inventory -g inventory /data
WORKDIR /app
COPY backend/pyproject.toml ./
COPY backend/api ./api
COPY backend/db ./db
COPY backend/domain ./domain
COPY backend/ops ./ops
RUN pip install --no-cache-dir .
USER 10001:10001
CMD ["python", "-m", "uvicorn", "api.main:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log", "--no-proxy-headers"]
