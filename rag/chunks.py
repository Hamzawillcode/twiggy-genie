"""One retrievable record per dish ID. Glosses describe food styles for search only."""

import re


GLOSSES = {
    "Biryani": {
        "Egg Biryani": "Aromatic spiced rice with boiled eggs",
        "Hyderabadi Chicken Biryani": "Hyderabad style layered basmati rice with marinated chicken and fragrant spices",
        "Mutton Biryani": "Slow cooked mutton, goat or lamb meat, and fragrant long grain rice with spices",
        "Paneer Biryani": "Fragrant spiced rice with cubes of Indian cottage cheese",
        "Veg Dum Biryani": "Mixed vegetables and aromatic rice steamed together in a sealed pot",
    },
    "Chinese": {
        "Chilli Paneer": "Indo Chinese cottage cheese cubes with peppers and hot chilli sauce",
        "Egg Fried Rice": "Wok fried rice tossed with scrambled eggs",
        "Kung Pao Chicken": "Sichuan stir fried chicken with dried chillies and a tangy sauce",
        "Schezwan Fried Rice": "Spicy Indo Chinese rice stir fried with red chilli and garlic sauce",
        "Veg Hakka Noodles": "Indo Chinese vegetable noodles stir fried in a wok with shredded vegetables",
        "Veg Manchurian": "Fried vegetable dumpling balls in a tangy Indo Chinese sauce",
    },
    "Desserts": {
        "Chocolate Brownie": "Rich fudgy baked chocolate cake square",
        "Fruit Custard": "Chilled creamy pudding with mixed fresh fruit",
        "Gulab Jamun": "Soft fried milk dough balls soaked in sweet sugar syrup",
        "Peanut Chikki": "Crunchy groundnut and jaggery brittle candy",
        "Rasmalai": "Soft cheese patties in chilled sweet spiced milk",
    },
    "Healthy": {
        "Grilled Chicken Bowl": "Grilled chicken served as a protein rich bowl meal",
        "Millet Khichdi": "Warm comforting one pot porridge of lentils and millet grains",
        "Paneer Tikka Salad": "Grilled spiced cottage cheese with fresh salad vegetables",
        "Quinoa Salad": "Light grain salad with quinoa and fresh vegetables",
        "Sprouts Chaat": "Tangy snack of sprouted beans and chopped vegetables",
    },
    "North Indian": {
        "Aloo Paratha": "Pan fried flatbread stuffed with seasoned mashed potato",
        "Butter Chicken": "Murgh makhani chicken curry in a creamy buttery tomato gravy",
        "Chole Bhature": "Spiced chickpea curry with fluffy deep fried bread",
        "Dal Makhani": "Slow cooked black lentils in a rich buttery gravy",
        "Jeera Rice": "Fragrant rice seasoned with toasted cumin seeds",
        "Kadai Paneer": "Indian cottage cheese with bell peppers in a spiced tomato masala",
        "Paneer Butter Masala": "Cottage cheese curry with creamy buttery tomato gravy",
        "Rogan Josh": "Kashmiri style lamb or mutton curry with aromatic red gravy",
    },
    "Seafood": {
        "Crab Masala": "Coastal crab shellfish cooked in thick spiced masala",
        "Fish Fry": "Crisp fried fish with a seasoned crust",
        "Prawn Curry": "Coastal shrimp shellfish in a spiced curry gravy",
        "Veg Thali": "Coastal vegetarian platter with a selection of side dishes",
    },
    "South Indian": {
        "Chettinad Chicken": "Tamil chicken curry with roasted spices and black pepper",
        "Idli Sambar": "Soft steamed rice and lentil cakes with vegetable lentil stew for breakfast",
        "Lemon Rice": "Tangy yellow rice seasoned with lemon juice",
        "Masala Dosa": "Thin crisp rice and lentil breakfast crepe filled with spiced potatoes",
        "Medu Vada": "Crispy savoury ring shaped lentil fritters for breakfast",
        "Mysore Masala Dosa": "Crisp rice crepe with spicy red chutney and potato filling",
        "Rava Upma": "Warm savoury semolina porridge for breakfast",
    },
    "Street Food": {
        "Bhel Puri": "Crunchy puffed rice chaat with tangy chutneys",
        "Chicken Kathi Roll": "Kolkata style flatbread wrap filled with spiced chicken",
        "Dabeli": "Gujarati bun sandwich with sweet and spicy mashed potato filling",
        "Pani Puri": "Golgappa or puchka crispy hollow shells filled with tangy spiced water",
        "Pav Bhaji": "Mumbai mashed vegetable curry with toasted bread rolls",
        "Vada Pav": "Mumbai street burger with a fried potato fritter in a soft bun",
    },
}

_SUFFIX = re.compile(r"(?: \(Coastal\))?(?: \((?:Combo|Large|Regular|Special)\))?")


def build_chunks(restaurants: list[dict], dishes: list[dict]) -> list[dict]:
    """Join v1 records by ID. Repeated menu names intentionally share embedding text."""
    by_id = {r["id"]: r for r in restaurants}
    if len(by_id) != len(restaurants):
        raise ValueError("duplicate restaurant ID")
    chunks = {}
    for dish in dishes:
        key = dish["id"]
        if key in chunks:
            raise ValueError("duplicate dish ID")
        restaurant = by_id.get(dish["restaurant_id"])
        if restaurant is None:
            raise ValueError("orphan dish")
        cuisine = restaurant["cuisine"]
        name = dish["name"]
        base = name.split(" (", 1)[0]
        gloss = GLOSSES.get(cuisine, {}).get(base)
        if not gloss or not _SUFFIX.fullmatch(name[len(base):]):
            raise ValueError("unreviewed cuisine, dish name or variant")
        chunks[key] = {
            "id": key,
            "restaurant_id": restaurant["id"],
            "name": name,
            "base": base,
            "city": restaurant["city"],
            "cuisine": cuisine,
            "text": f"{base}. {gloss}. {cuisine}.",
            "veg_type": dish["veg_type"],
            "jain_friendly": dish["jain_friendly"],
            "allergens": dish["allergens"].copy(),
            "price": dish["price"],
            "spice_level": dish["spice_level"],
            "prep_minutes": dish["prep_minutes"],
            "rating": dish["rating"],
            "is_open": restaurant["is_open"],
        }
    return [chunks[key] for key in sorted(chunks)]
