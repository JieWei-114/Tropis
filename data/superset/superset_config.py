import os

SECRET_KEY = os.environ["SUPERSET_SECRET_KEY"]
SQLALCHEMY_DATABASE_URI = os.environ.get("SUPERSET_DB_URL", "sqlite:////app/superset_home/superset.db")

APP_NAME = "Tropis"

# The first eight of a palette checked for colour blindness and contrast.
EXTRA_CATEGORICAL_COLOR_SCHEMES = [
    {
        "id": "tropis",
        "label": "Tropis",
        "isDefault": True,
        "colors": ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"],
    }
]
EXTRA_SEQUENTIAL_COLOR_SCHEMES = [
    {
        "id": "tropis_blue",
        "label": "Tropis blue",
        "isDefault": True,
        "isDiverging": False,
        "colors": ["#eaf3fd", "#bcd9f8", "#7fb5f0", "#257de0", "#134f94"],
    }
]

# Charts are asked again after 5 minutes; gold changes once an hour.
CACHE_CONFIG = {"CACHE_TYPE": "SimpleCache", "CACHE_DEFAULT_TIMEOUT": 300}
DATA_CACHE_CONFIG = CACHE_CONFIG
