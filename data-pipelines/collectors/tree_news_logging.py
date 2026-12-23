"""Local rotating operation logs shared by the Tree receiver and importer."""
import logging
import sys
from logging.handlers import RotatingFileHandler
from pathlib import Path
from time import gmtime

LOG_DIR = Path(__file__).resolve().parents[2] / 'cleaned-data/logs/tree-news'


def configure_logging(logger, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    formatter = logging.Formatter('%(asctime)s.%(msecs)03dZ %(levelname)s %(name)s pid=%(process)d %(message)s',
                                  datefmt='%Y-%m-%dT%H:%M:%S')
    formatter.converter = gmtime
    logger.setLevel(logging.INFO)
    logger.propagate = False
    for handler in logger.handlers[:]:
        logger.removeHandler(handler)
        handler.close()
    for handler in (logging.StreamHandler(sys.stderr),
                    RotatingFileHandler(path, maxBytes=10 * 1024 * 1024, backupCount=5, encoding='utf-8')):
        handler.setFormatter(formatter)
        logger.addHandler(handler)
