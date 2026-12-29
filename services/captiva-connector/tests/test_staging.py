import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

from staging import summarize_events, summarize_products, build_envelope, sha256, export_summary, extract_void_orders

JOURNAL = """<report><orders>
<order>
<header orderid="111" />
<products>
  <product prodid="1001" description="Chicken" type="combo" qty="1" sellprice="25.50"/>
  <product prodid="1002" description="Drink" qty="2" sellprice="5.00"/>
</products>
<payments><payment status="standard" value="35.50"/><payment status="refund" value="25.50"/></payments>
<history>
  <histdata code="REFUND" id="101" systemid="a" date="01 Sep 2026"
    time="12:30" desc="Payment Refunded" val="25.50" vposuser="8"/>
  <histdata code="ORDER" id="102" systemid="b" date="01 Sep 2026" time="12:31"/>
  <histdata code="REMITEMS" id="103" systemid="c" date="01 Sep 2026"
    time="12:33" desc="Removing 11 items from order." />
</history>
</order>
</orders></report>"""


class TestStaging(unittest.TestCase):
    def test_stable_event_identity_does_not_depend_on_positions(self):
        root = ET.fromstring(JOURNAL)
        p1 = summarize_events(root, "jnl_01sep2026_01584_example.xml")
        p2 = summarize_events(root, "jnl_01sep2026_01584_example.xml")
        self.assertEqual(p1["events"], p2["events"])
        self.assertEqual(len(p1["events"]), 2)
        self.assertEqual(p1["events"][0]["original_amount"], "25.50")
        self.assertEqual(p1["events"][1]["removed_item_count"], 11)
        self.assertNotIn("desc", p1["events"][0])
        self.assertEqual(len(p1["events"][0]["source_event_key"]), 64)

    def test_service_charge_operator_name_and_local_time(self):
        xml = """<report><orders><order><history>
          <histdata code="SERCHG" id="99" systemid="a"
            date="01 Sep 2026" time="21:15"
            desc="service charge Delete by user: Monica" />
          </history></order></orders></report>"""
        events = summarize_events(ET.fromstring(xml), "jnl_01sep2026_01584_example.xml")["events"]
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["event_type"], "service_charge_deleted")
        self.assertEqual(events[0]["source_operator"], "Monica")
        self.assertEqual(events[0]["source_date_text"], "01 Sep 2026")
        self.assertEqual(events[0]["source_time_text"], "21:15")
        self.assertNotIn("desc", events[0])

    def test_missing_native_id_fails_closed(self):
        xml = JOURNAL.replace('id="103"', "")
        v = summarize_events(ET.fromstring(xml), "jnl_01sep2026_01584_example.xml")
        self.assertEqual(v["unidentified_exception_count"], 1)
        self.assertEqual(len(v["events"]), 1)

    def test_duplicate_native_events_fail_closed(self):
        xml = JOURNAL.replace(
            '</history>',
            '<histdata code="REFUND" id="101" systemid="a" date="01 Sep 2026" time="12:30" val="25.50"/></history>'
        )
        with self.assertRaisesRegex(ValueError, "Duplicate native"):
            summarize_events(ET.fromstring(xml), "jnl_01sep2026_01584_example.xml")

    def test_identical_cross_order_history_is_counted_once(self):
        xml = """<report><orders>
          <order><header ordnum="145" orderstatus="VOID"/>
            <history><histdata code="REFUND" id="27" systemid="3"
              date="13 Feb 2026" time="21:55:25" val="30.00"/></history>
          </order>
          <order><header ordnum="119" orderstatus="std"/>
            <payments><payment status="refund" value="30.00"/></payments>
            <history><histdata code="REFUND" id="27" systemid="3"
              date="13 Feb 2026" time="21:55:25" val="30.00"/></history>
          </order></orders></report>"""
        root = ET.fromstring(xml)
        result = summarize_events(root, "jnl_13feb2026_02136.xml")
        self.assertEqual(len(result["events"]), 1)
        self.assertEqual(result["shared_cross_order_event_count"], 1)
        # Payment-ledger rows are independent of shared history events.
        from staging import summarize_payments
        self.assertEqual(summarize_payments(root)["journal_refund_payments"], "30.00")

    def test_cross_order_same_native_id_different_attributes_fails_closed(self):
        xml = """<report><orders>
          <order><history><histdata code="REFUND" id="27" systemid="3"
            date="13 Feb 2026" time="21:55:25" val="30.00"/></history></order>
          <order><history><histdata code="REFUND" id="27" systemid="3"
            date="13 Feb 2026" time="21:55:25" val="50.00"/></history></order>
          </orders></report>"""
        with self.assertRaisesRegex(ValueError, "Duplicate native"):
            summarize_events(ET.fromstring(xml), "jnl_13feb2026_02136.xml")

    def test_product_values_are_not_reported_as_revenue(self):
        x = summarize_products(ET.fromstring(JOURNAL))
        self.assertEqual(x[0]["raw_value_not_revenue"], "25.50")
        self.assertEqual(x[1]["quantity"], "2")
        self.assertEqual(x[1]["raw_value_not_revenue"], "10.00")
        self.assertTrue(all("gross" not in p for p in x))

    def test_staging_requires_journal_order_count(self):
        with patch("staging.dashboard", return_value={
            "official_gross": "35.50", "official_net": "30.00",
            "official_vat": "5.50", "official_orders": 5,
        }):
            with patch("staging.get_final_journal", return_value=(
                "jnl_01sep2026_01584_example.xml", ET.fromstring(JOURNAL), "complete"
            )):
                data = build_envelope({}, "01584", "2026-09-01")
        self.assertFalse(data["safe_to_stage"])
        self.assertEqual(data["snapshot"]["journal_coverage"], "requires_review")
        self.assertEqual(data["events"], [])
        self.assertEqual(data["products"], [])

    def test_void_orders_do_not_inflate_official_order_count(self):
        xml = """<report><orders>
          <order><header orderid="1" orderstatus="std"/></order>
          <order><header orderid="2" orderstatus="VOID"/></order>
          <order><header orderid="3" orderstatus="std"/></order>
          <order><header orderid="4" orderstatus="VOID"/></order>
          </orders></report>"""
        with patch("staging.dashboard", return_value={
            "official_gross": "50.00", "official_net": "45.00",
            "official_vat": "5.00", "official_orders": 2,
        }), patch("staging.get_final_journal", return_value=(
            "jnl_07nov2026_01584_example.xml", ET.fromstring(xml), "complete"
        )):
            data = build_envelope({}, "01584", "2026-11-07")
        self.assertTrue(data["safe_to_stage"])
        self.assertEqual(data["snapshot"]["official_orders"], 2)
        self.assertEqual(data["snapshot"]["journal_coverage"], "complete")

    def test_unknown_order_status_fails_closed(self):
        xml = """<report><orders>
          <order><header orderid="1" orderstatus="std"/></order>
          <order><header orderid="2" orderstatus="PENDING"/></order>
          </orders></report>"""
        with patch("staging.dashboard", return_value={
            "official_gross": "25.00", "official_net": "20.00",
            "official_vat": "5.00", "official_orders": 1,
        }), patch("staging.get_final_journal", return_value=(
            "jnl_07nov2026_01584_example.xml", ET.fromstring(xml), "complete"
        )):
            data = build_envelope({}, "01584", "2026-11-07")
        self.assertFalse(data["safe_to_stage"])
        self.assertIn("Unknown Captiva journal order statuses require review", data["issues"])

    def test_void_investigation_tracks_actual_void_operator_and_refunds(self):
        xml = """<report><orders><order>
        <header orderstatus="VOID" ordnum="036" systemid="1" ordercdid="1"
          vposuser="Florina Floor" saledate="07/Nov/2026" saletime="18:52:04"
          voidcategory="No Category"/>
        <products><product prodid="10000033" description="Sticky Toffee"
          qty="1" sellprice="10.50"/></products>
        <history>
          <histdata code="ORDER" id="1" systemid="1" date="07 Nov 2026" time="18:52:04" vposuser="Florina Floor"/>
          <histdata code="DISCOUNT" id="2" systemid="1" date="07 Nov 2026" time="18:52:16" val="3.15" vposuser="Florina Floor"/>
          <histdata code="REFUND" id="3" systemid="1" date="07 Nov 2026" time="18:54:13" val="7.35" vposuser="Florina Floor"/>
          <histdata code="VOID" id="4" systemid="1" date="07 Nov 2026" time="18:56:16" val="7.35" vposuser="Michaella Floor"/>
          <histdata code="REFUND" id="5" systemid="1" date="07 Nov 2026" time="18:56:58" val="7.35" vposuser="Florina Floor"/>
        </history></order></orders></report>"""
        root = ET.fromstring(xml)
        first = extract_void_orders(root, "jnl_07nov2026_01584_example.xml", "01584", "2026-11-07")
        second = extract_void_orders(root, "jnl_07nov2026_01584_example.xml", "01584", "2026-11-07")
        self.assertEqual(first, second)
        self.assertEqual(len(first), 1)
        v = first[0]
        self.assertEqual(v["order_number"], "036")
        self.assertEqual(v["void_operator"], "Michaella Floor")
        self.assertEqual(v["recorded_void_value_not_loss"], "7.35")
        self.assertEqual(v["products"][0]["description"], "Sticky Toffee")
        self.assertEqual(len([h for h in v["history"] if h["code"] == "REFUND"]), 2)
        self.assertIsNone(v["void_category"])
        self.assertFalse(v["financial_loss_verified"])
        self.assertNotIn("desc", str(v["history"]))

    def test_void_order_missing_identity_fails_closed(self):
        xml = """<report><orders><order><header orderstatus="VOID" ordnum="005"/>
          <history><histdata code="VOID" val="40.90"/></history>
          </order></orders></report>"""
        with self.assertRaisesRegex(ValueError, "missing native identity"):
            extract_void_orders(ET.fromstring(xml), "journal.xml", "01584", "2026-11-07")

    def test_missing_journal_keeps_financial_snapshot_no_exception_zero(self):
        with patch("staging.dashboard", return_value={
            "official_gross": "2396.81", "official_net": "2178.09",
            "official_vat": "218.72", "official_orders": 53,
        }):
            with patch("staging.get_final_journal", return_value=(
                None, None, "dashboard_only"
            )):
                data = build_envelope({}, "02136", "2026-09-01")
        self.assertTrue(data["safe_to_stage"])
        self.assertEqual(data["snapshot"]["official_orders"], 53)
        summary = export_summary(data)
        self.assertIsNone(summary["exceptions"])
        self.assertIsNone(summary["products"])

    def test_complete_sample(self):
        with patch("staging.dashboard", return_value={
            "official_gross": "35.50", "official_net": "30.00",
            "official_vat": "5.50", "official_orders": 1,
        }):
            with patch("staging.get_final_journal", return_value=(
                "jnl_01sep2026_01584_example.xml", ET.fromstring(JOURNAL), "complete"
            )):
                data = build_envelope({}, "01584", "2026-09-01")
        self.assertTrue(data["safe_to_stage"])
        self.assertEqual(len(data["events"]), 2)
        self.assertEqual(len(data["products"]), 2)
        self.assertEqual(data["snapshot"]["journal_standard_payments"], "35.50")
        self.assertEqual(data["snapshot"]["journal_refund_payments"], "25.50")
        self.assertEqual(data["snapshot"]["journal_payment_records"], 2)
        self.assertEqual(data["source_fingerprint"], sha256({"snapshot": data["snapshot"], "events": data["events"], "products": data["products"]}))
        self.assertFalse(data["reconciled"])


if __name__ == "__main__":
    unittest.main()
