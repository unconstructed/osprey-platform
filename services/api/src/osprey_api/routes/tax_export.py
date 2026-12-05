from fastapi import APIRouter
from fastapi.responses import Response

from ..auth import CurrentUser, Db
from ..taxexport import tax_csv

router = APIRouter()


@router.get("/tax-export.csv")
def tax_export(db: Db, user: CurrentUser) -> Response:
    return Response(tax_csv(db, user.key), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="osprey-pretend-trades.csv"'})
