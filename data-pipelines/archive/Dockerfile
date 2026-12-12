FROM python:3.13-slim-bookworm
WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements.txt
COPY archive.py test_archive.py ./
RUN python -m unittest -v test_archive
ENTRYPOINT ["python", "-u", "/srv/archive.py"]
