import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import owner_payments as op
from staging import summarize_events


def example(i):
    cash=i==1
    root=ET.fromstring('<root><orders><order><header ordnum="007" vposuser="Test"/><history/><payments/></order></orders></root>')
    day=op.DAYS[i][1]
    ET.SubElement(root.find('.//history'),'histdata',code='REFUND',date=day,time='20:40:21',id='3',systemid='x')
    for status,method,value,clock in [
        ('refund','cash' if cash else 'Visa','548.80' if cash else '193.49','20:39:36'),
        ('standard','cash' if cash else 'Visa','120.00' if cash else '175.90','20:40:29')]+(
        [('standard','Visa','428.80','20:40:55')] if cash else []):
        ET.SubElement(root.find('.//payments'),'payment',status=status,desc=method,value=value,date=day,time=clock,transid='sensitive')
    return root


class Tests(unittest.TestCase):
    def test_examples(self):
        for i in [0,1]:
            root=example(i)
            doc=op.evidence(*op.DAYS[i],'test.xml',root)
            self.assertTrue(op.proof(doc))
            self.assertNotIn('sensitive',str(doc))
            actual=summarize_events(root,'test.xml')['events'][0]['source_event_key']
            self.assertEqual(doc['orders'][0]['events'][0]['event_key'],actual)
            doc['orders'][0]['payments'][1]['at']=None
            self.assertFalse(op.proof(doc))

    def test_ambiguous(self):
        row=ET.fromstring('<payment method="cash card" time="13:59" date="2026-11-28" value="10"/>')
        self.assertEqual(op.payment(row)['method'],'unknown')
        self.assertIsNone(op.payment(row)['at'])
        for amount in ['','NaN','0.001']:
            row.set('value',amount)
            with self.assertRaises(ValueError):
                op.payment(row)

    @patch.object(op.time,'sleep')
    @patch.object(op.c,'load_credentials',return_value={})
    @patch.object(op,'get_final_journal')
    @patch.object(op,'send')
    def test_block_partial_pilot(self,send,journal,*_):
        journal.side_effect=[('test.xml',example(0),'complete'),(None,None,'dashboard_only')]
        send.return_value='validated'
        self.assertEqual(op.run(op.DAYS[:2],pilot=True),1)
        self.assertEqual([x.args[1] for x in send.call_args_list],['preview'])

    @patch.object(op.time,'sleep')
    @patch.object(op.c,'load_credentials',return_value={})
    @patch.object(op,'get_final_journal')
    @patch.object(op,'send')
    def test_preview_before_save(self,send,journal,*_):
        journal.side_effect=[('test.xml',example(i),'complete') for i in [0,1]]
        send.side_effect=['validated','validated','saved','unchanged']
        self.assertEqual(op.run(op.DAYS[:2],pilot=True),0)
        self.assertEqual([x.args[1] for x in send.call_args_list],['preview','preview','stage','stage'])


if __name__=='__main__':
    unittest.main()
