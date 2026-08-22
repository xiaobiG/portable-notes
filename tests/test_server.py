import http.client
import threading
import unittest
from pathlib import Path

import start_notes


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.server = start_notes.build_server(port=0, root=Path(__file__).resolve().parents[1])
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.port = self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def request(self, path):
        connection = http.client.HTTPConnection('127.0.0.1', self.port, timeout=3)
        connection.request('GET', path)
        response = connection.getresponse()
        body = response.read()
        headers = {key.lower(): value for key, value in response.getheaders()}
        connection.close()
        return response.status, headers, body

    def test_binds_loopback_only(self):
        self.assertEqual(self.server.server_address[0], '127.0.0.1')

    def test_root_serves_app_without_directory_listing(self):
        status, headers, body = self.request('/')
        self.assertEqual(status, 200)
        self.assertIn(b'Portable Notes', body)
        self.assertTrue(headers['content-type'].startswith('text/html'))

    def test_manifest_has_correct_mime_type(self):
        status, headers, _ = self.request('/manifest.webmanifest')
        self.assertEqual(status, 200)
        self.assertTrue(headers['content-type'].startswith('application/manifest+json'))

    def test_development_files_are_not_served(self):
        for path in ('/package.json', '/start_notes.py', '/tests/app.e2e.mjs', '/../package.json'):
            with self.subTest(path=path):
                status, _, _ = self.request(path)
                self.assertEqual(status, 404)

    def test_rejects_a_second_server_on_the_same_port(self):
        with self.assertRaises(OSError):
            other = start_notes.build_server(port=self.port, root=Path(__file__).resolve().parents[1])
            other.server_close()

    def test_directory_listing_is_disabled(self):
        status, _, _ = self.request('/assets/')
        self.assertEqual(status, 404)


if __name__ == '__main__':
    unittest.main()
