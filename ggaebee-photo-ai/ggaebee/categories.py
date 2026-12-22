"""사진 유형 18종과 유형별로 쓰는 스타일."""

from __future__ import annotations

# 키: (한국어 이름, 기본 스타일)
CATEGORIES: dict[str, tuple[str, str]] = {
    "meat": ("고기 및 육류", "food"),
    "korean": ("한식", "food"),
    "western": ("양식", "food"),
    "chinese": ("중식", "food"),
    "japanese": ("일식", "food"),
    "dessert": ("디저트", "cafe"),
    "cafe": ("카페 및 음료", "cafe"),
    "restaurant": ("레스토랑", "restaurant"),
    "exterior": ("매장 외관", "space"),
    "interior": ("매장 내부", "space"),
    "menu": ("메뉴판", "product"),
    "product": ("제품", "product"),
    "person": ("인물", "portrait"),
    "travel": ("여행", "travel"),
    "landscape": ("풍경", "travel"),
    "night": ("야경", "night"),
    "pet": ("반려동물", "portrait"),
    "etc": ("기타", "neutral"),
}
FOOD = {"meat", "korean", "western", "chinese", "japanese", "dessert", "cafe"}

# 로컬 모델(CLIP)에 넣는 설명문. 바꾸면 tools/build_text_embeddings.py를 다시 실행해야 한다.
PROMPTS: dict[str, list[str]] = {
    "meat": ["a close-up photo of grilled meat", "a photo of a steak", "a photo of korean barbecue meat on a grill",
             "a photo of raw beef slices on a plate", "a photo of grilled pork ribs", "a photo of a filet mignon steak dinner"],
    "korean": ["a photo of korean food", "a photo of bibimbap in a bowl", "a photo of korean side dishes banchan",
               "a photo of kimchi stew in a hot pot", "a photo of a korean meal on the table", "a photo of tteokbokki"],
    "western": ["a photo of pasta on a plate", "a photo of a pizza", "a photo of a hamburger with french fries",
                "a photo of risotto", "a photo of western food on a plate", "a photo of a salad"],
    "chinese": ["a photo of chinese food", "a photo of dim sum dumplings in a bamboo steamer", "a photo of peking duck",
                "a photo of hot and sour soup", "a photo of jajangmyeon black bean noodles", "a photo of sweet and sour pork"],
    "japanese": ["a photo of japanese food", "a photo of sushi", "a photo of sashimi", "a photo of a bowl of ramen",
                 "a photo of tempura and udon", "a photo of takoyaki"],
    "dessert": ["a photo of a dessert", "a photo of a slice of cake", "a photo of ice cream", "a photo of macarons",
                "a photo of tiramisu", "a photo of pastries and bread"],
    "cafe": ["a photo of a cup of coffee", "a photo of a latte with latte art", "a photo of an iced drink in a cafe",
             "a photo of a beverage in a glass on a cafe table", "a photo of tea in a cup",
             "a photo of a coffee cup and a snack on a table"],
    "restaurant": ["a photo of a fine dining table setting", "a photo of a wine bar with wine glasses",
                   "a photo of an elegant dimly lit restaurant", "a photo of a restaurant table with several dishes and wine"],
    "exterior": ["a photo of a restaurant storefront", "a photo of the outside of a shop with a sign",
                 "a photo of a cafe building exterior", "a photo of a store entrance on the street"],
    "interior": ["a photo of the interior of a cafe", "a photo of the inside of a restaurant with empty tables and chairs",
                 "a photo of an indoor room interior", "a photo of a store interior with shelves"],
    "menu": ["a photo of a restaurant menu with text and prices", "a photo of a menu board on the wall", "a photo of a page of printed text"],
    "product": ["a product photo on a plain background", "a photo of a cosmetic product package", "a photo of a product box",
                "a photo of an electronic gadget on a desk"],
    "person": ["a portrait photo of a person", "a photo of a man", "a photo of a woman", "a photo of people posing", "a selfie"],
    "travel": ["a travel photo of a famous landmark", "a photo of a tourist attraction", "a photo of an old town street",
               "a photo of a temple or palace"],
    "landscape": ["a landscape photo of mountains", "a photo of a beach and the ocean", "a photo of a forest and a lake",
                  "a photo of the sky over a field", "a scenic nature view", "a photo of ocean waves and sand", "a photo of snow covered mountains"],
    "night": ["a photo of a city at night", "a night view with city lights", "a photo of a street at night",
              "a photo taken outdoors at night", "a photo of illuminated buildings after dark"],
    "pet": ["a photo of a dog", "a photo of a cat", "a photo of a pet"],
    "etc": ["a photo of a vehicle", "a screenshot of a phone", "a photo of random objects", "a photo of a tool"],
}

# 밝게 만들지, 어두운 분위기를 살릴지 판단하기 위한 설명문 쌍
MOOD_PROMPTS: dict[str, list[str]] = {
    "moody": ["a moody photo of a dimly lit restaurant", "a photo with candlelight atmosphere", "a dark moody low-key photo with warm ambient light"],
    "bright": ["a bright airy photo with natural light", "a photo in a well lit room", "a bright daylight photo"],
}


def label(key: str | None) -> str:
    return CATEGORIES[key][0] if key in CATEGORIES else "미분류"


def style_of(key: str | None) -> str:
    return CATEGORIES[key][1] if key in CATEGORIES else "neutral"
