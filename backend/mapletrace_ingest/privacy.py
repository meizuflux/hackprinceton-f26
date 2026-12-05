"""Field names that must stay out of model features and normalized views."""

import re

PROTECTED_KEYS = re.compile(r"(issuing_country|nationality|citizenship|ethnicity|race|religion|national_id_country|"
                            r"place_of_birth|immigration)", re.I)
