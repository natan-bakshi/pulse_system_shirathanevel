import React, { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { base44 } from "@/api/base44Client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Plus, Trash2, CreditCard } from "lucide-react";
import { getCurrencySymbol, getEffectiveCurrency, convertCurrency } from "@/components/utils/currencyUtils";
import CashWarning from "@/components/billing/CashWarning";
import { format } from "date-fns";
import { he } from "date-fns/locale";
import {useLanguage} from '@/i18n/LanguageProvider';

export default function PaymentManager({ payments = [], onPaymentsChange, isReadOnly = false, eventPrimaryCurrency = 'ILS', exchangeRate = 3.6 }) {
  const {t: uiTranslate}=useLanguage();
  // Shared cache with the rest of the screens; a failed read only hides the cash reminder.
  const { data: settingRows } = useQuery({ queryKey: ['appSettings'], queryFn: () => base44.entities.AppSettings.list(), enabled: !isReadOnly, staleTime: 5 * 60 * 1000 });
  const settings = settingRows && Object.fromEntries(settingRows.map(row => [row.setting_key, row.setting_value]));
  const [localPayments, setLocalPayments] = useState(payments);

  const addPayment = () => {
    const newPayment = {
      id: `temp_${Date.now()}`,
      amount: 0,
      payment_date: new Date().toISOString().split('T')[0],
      payment_method: 'cash',
      notes: '',
      isNew: true
    };
    
    const updatedPayments = [...localPayments, newPayment];
    setLocalPayments(updatedPayments);
    onPaymentsChange(updatedPayments);
  };

  const removePayment = (paymentId) => {
    const updatedPayments = localPayments.filter(p => p.id !== paymentId);
    setLocalPayments(updatedPayments);
    onPaymentsChange(updatedPayments);
  };

  const updatePayment = (paymentId, field, value) => {
    const updatedPayments = localPayments.map(p => 
      p.id === paymentId ? { ...p, [field]: value } : p
    );
    setLocalPayments(updatedPayments);
    onPaymentsChange(updatedPayments);
  };

  const getPaymentMethodText = (method) => {
    const methods = {
      cash: "מזומן",
      bank_transfer: "העברה בנקאית",
      check: "צ'ק",
      credit_card: "כרטיס אשראי"
    };
    return methods[method] || method;
  };

  const totalPaid = localPayments.reduce((sum, p) => {
    const amount = parseFloat(p.amount) || 0;
    const paymentCurrency = getEffectiveCurrency(p.currency, eventPrimaryCurrency);
    return sum + convertCurrency(amount, paymentCurrency, eventPrimaryCurrency, exchangeRate);
  }, 0);

  return (
    <Card>
      <CardHeader>
        <div className="flex justify-between items-center">
          <CardTitle className="flex items-center gap-2">
            <CreditCard className="h-5 w-5" />
            {uiTranslate("תשלומים")}
          </CardTitle>
          {!isReadOnly && (
            <Button type="button" onClick={addPayment} size="sm">
              <Plus className="h-4 w-4 ml-2" />
              {uiTranslate("הוסף תשלום")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent>
        <div className="space-y-4">
          {localPayments.map(payment => (
            <div key={payment.id} className="border rounded-lg p-4 bg-gray-50">
              {!isReadOnly ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <Label>{uiTranslate("סכום")}</Label>
                    <Input
                      type="number"
                      value={payment.amount}
                      onChange={(e) => updatePayment(payment.id, 'amount', e.target.value)}
                      placeholder="0"
                    />
                  </div>
                  <div>
                    <Label>{uiTranslate("מטבע")}</Label>
                    <button
                      type="button"
                      onClick={() => updatePayment(payment.id, 'currency', (getEffectiveCurrency(payment.currency, eventPrimaryCurrency)) === 'ILS' ? 'USD' : 'ILS')}
                      className="flex items-center gap-1 text-sm h-9 px-3 rounded border border-gray-300 hover:bg-gray-50 w-full justify-center"
                    >
                      {getCurrencySymbol(getEffectiveCurrency(payment.currency, eventPrimaryCurrency))} {getEffectiveCurrency(payment.currency, eventPrimaryCurrency) === 'ILS' ? uiTranslate("שקל") : uiTranslate("דולר")}
                    </button>
                    {(() => {
                      const paymentCurrency = getEffectiveCurrency(payment.currency, eventPrimaryCurrency);
                      const amount = parseFloat(payment.amount) || 0;
                      if (amount > 0 && paymentCurrency !== eventPrimaryCurrency) {
                        const converted = convertCurrency(amount, paymentCurrency, eventPrimaryCurrency, exchangeRate);
                        return (
                          <div className="text-xs text-gray-500 mt-1 text-center">
                            ≈ {getCurrencySymbol(eventPrimaryCurrency)}{converted.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </div>
                        );
                      }
                      return null;
                    })()}
                  </div>
                  <div>
                    <Label>{uiTranslate("תאריך תשלום")}</Label>
                    <Input
                      type="date"
                      value={payment.payment_date}
                      onChange={(e) => updatePayment(payment.id, 'payment_date', e.target.value)}
                    />
                  </div>
                  <div>
                    <Label>{uiTranslate("אמצעי תשלום")}</Label>
                    <Select
                      value={payment.payment_method}
                      onValueChange={(value) => updatePayment(payment.id, 'payment_method', value)}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="cash">{uiTranslate("מזומן")}</SelectItem>
                        <SelectItem value="bank_transfer">{uiTranslate("העברה בנקאית")}</SelectItem>
                        <SelectItem value="check">{uiTranslate("צ'ק")}</SelectItem>
                        <SelectItem value="credit_card">{uiTranslate("כרטיס אשראי")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex items-end">
                    <Button
                      type="button"
                      variant="destructive"
                      size="icon"
                      onClick={() => removePayment(payment.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="md:col-span-2">
                    <Label>{uiTranslate("הערות")}</Label>
                    <Textarea
                      value={payment.notes || ''}
                      onChange={(e) => updatePayment(payment.id, 'notes', e.target.value)}
                      placeholder={uiTranslate("הערות על התשלום...")}
                    />
                  </div>
                </div>
              ) : (
                <div className="flex justify-between items-center">
                  <div>
                    <p className="font-bold">{getCurrencySymbol(getEffectiveCurrency(payment.currency, eventPrimaryCurrency))}{payment.amount?.toLocaleString()}</p>
                    {(() => {
                      const paymentCurrency = getEffectiveCurrency(payment.currency, eventPrimaryCurrency);
                      const amount = parseFloat(payment.amount) || 0;
                      if (amount > 0 && paymentCurrency !== eventPrimaryCurrency) {
                        const converted = convertCurrency(amount, paymentCurrency, eventPrimaryCurrency, exchangeRate);
                        return (
                          <p className="text-xs text-gray-500">
                            ≈ {getCurrencySymbol(eventPrimaryCurrency)}{converted.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </p>
                        );
                      }
                      return null;
                    })()}
                    <p className="text-sm text-gray-600">
                      {format(new Date(payment.payment_date), "dd/MM/yyyy", { locale: he })} - {getPaymentMethodText(payment.payment_method)}
                    </p>
                    {payment.notes && <p className="text-sm text-gray-500">{payment.notes}</p>}
                  </div>
                </div>
              )}
            </div>
          ))}
          
          {localPayments.length === 0 && (
            <p className="text-center text-gray-500 py-4">{uiTranslate("לא נוספו תשלומים")}</p>
          )}
          
          {!isReadOnly && settings && <CashWarning payments={localPayments} currency={eventPrimaryCurrency} settings={settings} />}

          {localPayments.length > 0 && (
            <div className="border-t pt-4">
              <div className="flex justify-between items-center font-bold text-lg">
                <span>{uiTranslate("סה\"כ שולם:")}</span>
                <span className="text-green-600">{getCurrencySymbol(eventPrimaryCurrency)}{totalPaid.toLocaleString()}</span>
              </div>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}