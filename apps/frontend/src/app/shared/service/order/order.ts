import { HttpClient } from '@angular/common/http';
import { inject, Injectable } from '@angular/core';
import { environment } from '@environments/environment';
import {
  CancelOrderPayload,
  ConfirmOrderResponse,
  CreateOrderPaymentRequest,
  CreateReviewRequest,
  CreateReviewResponse,
  FinishOrderPayload,
  FinishOrderResponse,
  OrderDetails,
  OrderPaymentResponse,
  OrderSummaryResponse,
  OrdersResponse,
  ProviderOrderMutationResponse,
  ReviewTag,
} from './order.model';

@Injectable({
  providedIn: 'root',
})
export class Order {
  readonly #urlBase = environment.url + '/order';
  readonly #http = inject(HttpClient);

  getOrderByClient(clientId: string, page = 1) {
    return this.#http.get<OrdersResponse>(`${this.#urlBase}/client/${clientId}`, {
      params: { page, limit: 25 },
    });
  }

  getOrderByProvider(providerId: string, page = 1) {
    return this.#http.get<OrdersResponse>(`${this.#urlBase}/provider/${providerId}`, {
      params: { page, limit: 25 },
    });
  }

  getOrderSumary(orderId: string) {
    return this.#http.get<OrderSummaryResponse>(`${this.#urlBase}/${orderId}/summary`);
  }

  getOrderDetails(orderId: string) {
    return this.#http.get<OrderDetails>(`${environment.url}/orders/${orderId}`);
  }

  getOrderPayment(orderId: string) {
    return this.#http.get<OrderPaymentResponse>(`${environment.url}/orders/${orderId}/payment`);
  }

  createOrderPayment(orderId: string, payload: CreateOrderPaymentRequest) {
    return this.#http.post<OrderPaymentResponse>(
      `${environment.url}/orders/${orderId}/payment`,
      payload,
    );
  }

  getReviewTags() {
    return this.#http.get<ReviewTag[]>(`${environment.url}/review-tags`);
  }

  updateOrderStatus(orderId: string, status: string) {
    const action =
      status === 'EM_DESLOCAMENTO' ? 'on-the-way' : status === 'EM_ANDAMENTO' ? 'start' : null;
    if (!action) throw new Error('Unsupported order action');
    return this.#http.patch<OrderDetails>(`${this.#urlBase}/${orderId}/${action}`, {});
  }

  finishOrder(orderId: string, payload: FinishOrderPayload) {
    return this.#http.patch<FinishOrderResponse>(
      `${environment.url}/orders/${orderId}/finish`,
      payload,
    );
  }

  confirmOrderCompletion(orderId: string, clientNotes?: string) {
    return this.#http.patch<ConfirmOrderResponse>(`${environment.url}/orders/${orderId}/confirm`, {
      clientNotes,
    });
  }

  createReview(orderId: string, payload: CreateReviewRequest) {
    return this.#http.post<CreateReviewResponse>(
      `${environment.url}/orders/${orderId}/review`,
      payload,
    );
  }

  confirmOrder(orderId: string, providerId: string) {
    return this.#http.post<ProviderOrderMutationResponse>(
      `${this.#urlBase}/${orderId}/provider/${providerId}/confirm`,
      {},
    );
  }

  cancelOrder(orderId: string, providerId: string, payload: CancelOrderPayload) {
    return this.#http.post<ProviderOrderMutationResponse>(
      `${this.#urlBase}/${orderId}/provider/${providerId}/cancel`,
      payload,
    );
  }
}
