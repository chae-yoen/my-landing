# 인터넷 서버용. 내 컴퓨터에서 쓸 때는 필요 없다 (run.bat / run.command)
FROM python:3.13 AS fast
COPY ggaebee/imaging/fast.py ggaebee/imaging/_fast.c /build/
RUN python /build/fast.py

FROM python:3.13-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1 \
    MALLOC_ARENA_MAX=2 OPENCV_NUM_THREADS=1 OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
    GGAEBEE_CLOUD=1 GGAEBEE_HOME=/data/library GGAEBEE_EXPORT=/data/exports TZ=Asia/Seoul
WORKDIR /app
COPY requirements.txt requirements-server.txt ./
RUN pip install --no-cache-dir -r requirements-server.txt
COPY ggaebee ./ggaebee
COPY --from=fast /build/_fast.so ./ggaebee/imaging/
RUN python -c "from ggaebee.imaging import fast; assert fast.C"
CMD ["python", "-m", "ggaebee"]
