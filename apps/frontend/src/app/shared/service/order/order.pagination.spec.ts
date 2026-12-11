import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Order } from './order';

describe('Order pagination transport', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }),
  );
  afterEach(() => TestBed.inject(HttpTestingController).verify());
  it('requests one bounded client page without automatically fetching more', () => {
    TestBed.inject(Order).getOrderByClient('7', 2).subscribe();
    const http = TestBed.inject(HttpTestingController);
    const req = http.expectOne((r) => r.url.endsWith('/order/client/7'));
    expect(req.request.params.get('page')).toBe('2');
    expect(req.request.params.get('limit')).toBe('25');
    req.flush(Array.from({ length: 25 }, (_, id) => ({ id })));
    http.expectNone((r) => r.url.endsWith('/order/client/7'));
  });
  it('defaults provider requests to first page', () => {
    TestBed.inject(Order).getOrderByProvider('42').subscribe();
    const req = TestBed.inject(HttpTestingController).expectOne((r) =>
      r.url.endsWith('/order/provider/42'),
    );
    expect(req.request.params.get('page')).toBe('1');
    expect(req.request.params.get('limit')).toBe('25');
    req.flush([]);
  });
});
