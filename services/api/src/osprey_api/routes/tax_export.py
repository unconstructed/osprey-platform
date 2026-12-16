from fastapi import APIRouter
from fastapi.responses import Response

from .. import accounts
from ..auth import CurrentUser, Db
from ..taxexport import tax_csv

router = APIRouter()


@router.get("/tax-export.csv")
def tax_export(db: Db, user: CurrentUser) -> Response:
    name = "osprey-real-trades.csv" if accounts.is_real(user.key) else "osprey-pretend-trades.csv"
    return Response(tax_csv(db, user.key), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})
