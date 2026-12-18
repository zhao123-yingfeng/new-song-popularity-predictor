import os

ROOT_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
BACKEND_DIR = os.path.join(ROOT_DIR, "backend")
MODEL_DIR = os.path.join(ROOT_DIR, "models")
FRONTEND_DIR = os.path.join(ROOT_DIR, "frontend")
UPLOAD_DIR = os.path.join(ROOT_DIR, ".uploads_tmp")
CACHE_FILE = os.path.join(MODEL_DIR, "artist_cache.json")

MAX_UPLOAD_MB = 100
ALLOWED_AUDIO_EXT = {".mp3", ".mp4", ".m4a", ".aac", ".wav", ".flac", ".ogg", ".webm", ".mov"}
