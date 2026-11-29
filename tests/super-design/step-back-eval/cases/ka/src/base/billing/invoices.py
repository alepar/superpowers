from vendor import client


def push_invoice(invoice):
    return client.post_json("/v2/invoices", invoice)
