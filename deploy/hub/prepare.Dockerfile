FROM python:3.13-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 OPENBLAS_NUM_THREADS=1
RUN pip install --no-cache-dir numpy==2.5.5 pyarrow==26.0.1 tzdata==2026.6
COPY start.py deploy/hub/verify.py ./
COPY test/accept_features.py ./test/
COPY data-pipelines/ ./data-pipelines/
ENTRYPOINT ["python", "-u"]
CMD ["start.py", "--warehouse", "/package", "--name", "current", "--prepare-only"]
