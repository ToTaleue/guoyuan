FROM python:3.13.18-slim
WORKDIR /app
COPY deploy/init/history-requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
COPY data-pipelines/ingest/history_manifest.py ./
COPY deploy/init/import_history.py deploy/init/init_auth_database.py deploy/init/content_delivery.py ./
COPY deploy/init/mysql ./mysql
COPY deploy/init/clickhouse ./clickhouse
COPY deploy/openmetadata/*.py ./openmetadata/
COPY deploy/hub/feature_warehouse.py deploy/hub/feature_package.py deploy/hub/features.sql ./hub/
ENV PYTHONPATH=/app
ENTRYPOINT ["python", "-u", "/app/import_history.py"]
