# Derleme bağlamı depo köküdür: docker compose build route-service
FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1
WORKDIR /srv
COPY services/route-service/requirements.txt ./
RUN pip install -r requirements.txt
COPY services/route-service/app ./app
RUN useradd --system --uid 10001 app
USER app
EXPOSE 3000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "3000"]
