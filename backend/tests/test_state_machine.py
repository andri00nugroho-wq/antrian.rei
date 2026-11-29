import pytest
from fastapi import HTTPException

from app.models import Ticket, TicketStatus
from app.state_machine import assert_transition, transition


@pytest.mark.parametrize(
    ("current", "target", "allowed"),
    [
        (TicketStatus.WAITING, TicketStatus.CALLED, True),
        (TicketStatus.CALLED, TicketStatus.SERVING, True),
        (TicketStatus.CALLED, TicketStatus.SKIPPED, True),
        (TicketStatus.SKIPPED, TicketStatus.CALLED, True),
        (TicketStatus.SERVING, TicketStatus.COMPLETED, True),
        (TicketStatus.COMPLETED, TicketStatus.CALLED, False),
        (TicketStatus.CANCELLED, TicketStatus.SERVING, False),
    ],
)
def test_transition_rules(current, target, allowed):
    ticket = Ticket(status=current, call_count=0)
    if allowed:
        assert_transition(ticket, target)
        transition(ticket, target)
        assert ticket.status == target
    else:
        with pytest.raises(HTTPException):
            assert_transition(ticket, target)
