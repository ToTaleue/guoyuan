FROM python:3.13-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY load_market.py clickhouse.sql mysql.sql ./
CMD ["python", "load_market.py"]
