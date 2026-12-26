"""The customer's name for a mix of their own, crypto or stock ("Rainy day"). Without one it is called what it is:
"Your own mix". Only their own mixes can be named; ours keep their names."""

from osprey_strategies import by_slug
from sqlalchemy.orm import Session

from .models import MixName, Subscription

NAME_MAX = 40


def clean(name: str | None) -> str | None:
    """As typed, on one line and at most 40 characters. None: no name."""
    return " ".join((name or "").split())[:NAME_MAX].strip() or None


def get(session: Session, target_id: str) -> str | None:
    row = session.get(MixName, target_id)
    return row.name if row is not None else None


def name_of(session: Session, sub: Subscription) -> str:
    """What a crypto subscription is called: your own mix's name if you gave it one, else the strategy's. (A stock
    run's is stockmix.run_name.)"""
    spec = by_slug(sub.strategy).spec
    return (get(session, sub.id) if spec.own else None) or spec.name


def save(session: Session, target_id: str, name: str | None) -> None:
    """Gives the subscription or stock run this name (an empty one takes it off). Does not commit."""
    row, new = session.get(MixName, target_id), clean(name)
    if new is None:
        if row is not None:
            session.delete(row)
    elif row is None:
        session.add(MixName(target_id=target_id, name=new))
    else:
        row.name = new
    session.flush()
