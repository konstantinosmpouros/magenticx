# Base image
FROM python:3.12-slim

# Environment variables
ENV PYTHONDONTWRITEBYTECODE=1
ENV PYTHONUNBUFFERED=1

WORKDIR /app

# System packages: the fonts of the conversation PDF (engine/conversations/share_pdf/fonts.py).
# The slim base image has none, and without one the exporter refuses to draw.
#  - fonts-noto-core: Noto Sans, the document's text. The package holds the whole
#    Noto family (42 MB); only the four faces the PDF uses stay (about 2.2 MB),
#    deleted in the same layer so the image never carries the rest. Its licence
#    stays in /usr/share/doc/fonts-noto-core/copyright.
#  - fonts-dejavu-mono: DejaVu Sans Mono, for code.
#  - fonts-dejavu-core: DejaVu Sans, for the characters Noto Sans does not have
#    (arrows, box drawing, mathematics) and as the text's fallback.
# The checks at the end fail the build if a package ever moves or renames a face.
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-dejavu-core fonts-dejavu-mono fonts-noto-core \
    && find /usr/share/fonts/truetype/noto -type f \
         ! -name NotoSans-Regular.ttf ! -name NotoSans-Bold.ttf \
         ! -name NotoSans-Italic.ttf ! -name NotoSans-BoldItalic.ttf -delete \
    && cd /usr/share/fonts/truetype \
    && test -s noto/NotoSans-Regular.ttf && test -s noto/NotoSans-Bold.ttf \
    && test -s noto/NotoSans-Italic.ttf && test -s noto/NotoSans-BoldItalic.ttf \
    && test -s dejavu/DejaVuSans.ttf && test -s dejavu/DejaVuSansMono.ttf \
    && test -s /usr/share/doc/fonts-noto-core/copyright \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

# The release tag, passed in by CD (`--build-arg APP_VERSION=v2.17.17`). Read by
# settings.app.version: it stamps every log line and is reported by /health,
# which is how the deploy job confirms the new image is actually serving.
# Declared last so changing it never invalidates the dependency layers above.
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8002"]
