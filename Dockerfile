FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 ORDERLAB_DB=/data/orderlab.db ORDERLAB_MODE=offline
COPY requirements.lock.txt ./
RUN pip install --no-cache-dir -r requirements.lock.txt && pip check && useradd --system --uid 10001 lab && mkdir /data && chown lab /data
COPY orderlab ./orderlab
COPY web ./web
USER 10001
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=4s --start-period=20s --retries=3 CMD ["python","-c","import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/ready', timeout=3)"]
CMD ["python","-m","uvicorn","orderlab.asgi:create_app","--factory","--host","0.0.0.0","--port","8000","--no-proxy-headers"]
